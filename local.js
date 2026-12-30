'use strict';
// Без сервера: данные склада лежат в этом телефоне, документ передаётся клиенту ссылкой, ответ — ссылкой обратно.
(() => {
  const KEY = 'posuda-db', BASE = location.origin + location.pathname;
  const read = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) || d; } catch { return d; } };
  const write = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { throw new Error('Память телефона заполнена: удалите лишние фото'); } };
  // сжимаем, чтобы ссылка на большую выдачу помещалась в одно сообщение
  const through = async (bytes, stream) => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());
  const pack = async o => { let s = ''; for (const b of await through(new TextEncoder().encode(JSON.stringify(o)), new CompressionStream('deflate-raw'))) s += String.fromCharCode(b); return btoa(s).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,''); };
  const unpack = async s => JSON.parse(new TextDecoder().decode(await through(Uint8Array.from(atob(s.replace(/-/g,'+').replace(/_/g,'/')), c => c.charCodeAt(0)), new DecompressionStream('deflate-raw'))));
  const FIELDS = ['id','category','name','unit','rent_price','loss_price','damage_price','qty','got','good','damaged','received','claimed'];
  const DOC = ['id','token','client_name','client_phone','place','issue_date','due_date','deposit','status','accepted_by','rev','reopen'];
  const today = () => new Date(Date.now() + 5*3600e3).toISOString().slice(0,10);
  const num = (v, what, min = 0, max = 1e12) => { const n = Number(v || 0); if (!Number.isInteger(n) || n < min || n > max) throw new Error('Неверное число: ' + what); return n; };

  function totals(d) {
    const t = {issued:0,got:0,returned:0,lost:0,damaged:0,rent:0,lossFine:0,damageFine:0};
    for (const i of d.items) {
      const got = i.got ?? i.qty, lost = i.received ? got - i.good - i.damaged : 0;
      t.issued += i.qty; t.got += i.got ?? 0; t.returned += i.good + i.damaged; t.lost += lost; t.damaged += i.damaged;
      t.rent += got*i.rent_price; t.lossFine += lost*i.loss_price; t.damageFine += i.damaged*i.damage_price;
    }
    t.deposit = d.deposit; t.paid = d.payments.reduce((s,p) => s + p.amount, 0); t.total = t.rent + t.lossFine + t.damageFine;
    const bal = t.total - t.deposit - t.paid; t.due = Math.max(bal,0); t.refund = Math.max(-bal,0);
    return t;
  }
  const overdue = d => ['pending','with_client'].includes(d.status) && d.due_date < today();
  const clientLink = async d => BASE + '#d=' + await pack([DOC.map(k => d[k] ?? null), d.items.map(i => FIELDS.map(k => i[k] ?? null)), d.payments.map(p => [p.amount, p.method])]);
  const openLink = async s => { const [h, items, pays] = await unpack(s), obj = (keys, row) => Object.fromEntries(keys.map((k,n) => [k, row[n]]));
    return {...obj(DOC, h), items: items.map(r => obj(FIELDS, r)), payments: pays.map(([amount, method]) => ({amount, method}))}; };
  const view = async d => ({...d, totals: totals(d), overdue: overdue(d), share: await clientLink(d)});

  /* ---- клиент: открыл ссылку ---- */
  const hash = /#d=([A-Za-z0-9_-]+)/.exec(location.hash);
  async function clientDoc() {
    const d = await openLink(hash[1]), mine = read('posuda-c-' + d.token, {});
    // склад разрешил изменить: прежняя отметка клиента больше не действует
    if ((d.rev || 0) > (mine.rev || 0)) { delete mine.claimed; delete mine.reply; }
    if (d.status === 'pending' && mine.got) { d.status = 'with_client'; d.items.forEach(i => i.got = mine.got[i.id]); d.accepted_by = d.client_name; }
    if (d.status === 'with_client' && mine.claimed) { d.status = 'returned'; d.items.forEach(i => i.claimed = mine.claimed[i.id]); }
    return {...await view(d), reply: mine.reply, canReturn: !mine.claimed && (d.status === 'with_client' || !!d.reopen)};
  }
  async function clientApi(action, a) {
    if (action === 'me') { const d = await clientDoc(); return {role:'client', docs:[d], open:d.id}; }
    const d = await clientDoc();
    if (action === 'doc.get') return {doc: d};
    if (action === 'doc.ask') return {text: `Прошу разрешить изменить отметку по выдаче №${d.id}\n${BASE}#r=${await pack({t:d.token, k:'q'})}`};
    const mine = read('posuda-c-' + d.token, {}), map = {};
    let kind;
    if (action === 'doc.accept') { kind = 'a'; for (const x of a.items) map[x.id] = num(x.got, 'получено'); mine.got = map; }
    else if (action === 'doc.return') { if (!d.canReturn) throw new Error('Изменить отметку можно только с разрешения склада'); kind = 'r'; for (const x of a.items) map[x.id] = num(x.qty, 'возврат'); mine.claimed = map; mine.rev = d.rev || 0; }
    else throw new Error('Это действие только для склада');
    mine.reply = BASE + '#r=' + await pack({t:d.token, k:kind, i:map, v:d.rev || 0});
    write('posuda-c-' + d.token, mine);
    return {doc: await clientDoc()};
  }

  /* ---- склад ---- */
  const load = () => read(KEY, {seq:0, catalog:[], clients:[], docs:[]});
  function move(db, id, delta) {
    const c = db.catalog.find(x => x.id === id); if (!c) return;
    if (c.stock + delta < 0) throw new Error(`«${c.name}»: на складе только ${c.stock}`);
    c.stock += delta;
  }
  const restatus = d => { if (d.status.startsWith('closed')) d.status = totals(d).due > 0 ? 'closed_debt' : 'closed'; };
  function accept(db, d, map, by) {
    if (d.status !== 'pending') throw new Error('Приёмка по этому документу уже отмечена');
    for (const i of d.items) { const got = num(map[i.id], i.name, 0, 1e6); move(db, i.catalog_id, i.qty - got); i.got = got; }
    d.status = 'with_client'; d.accepted_by = by;
  }
  function stats(db) {
    const months = {}, lost = {}, debtors = {}, clients = {};
    for (const d of db.docs.filter(d => d.status !== 'cancelled')) {
      const t = totals(d), k = d.issue_date.slice(0,7), debt = d.status.startsWith('closed') ? t.due : 0;
      const m = months[k] ??= {month:k,docs:0,issued:0,returned:0,rent:0,lossFine:0,damageFine:0,paid:0,debt:0};
      m.docs++; m.debt += debt; for (const f of ['issued','returned','rent','lossFine','damageFine','paid']) m[f] += t[f];
      for (const i of d.items) { const n = i.received ? i.got - i.good - i.damaged : 0; if (n) { const x = lost[i.catalog_id] ??= {name:i.name,qty:0,sum:0}; x.qty += n; x.sum += n*i.loss_price; } }
      const c = clients[d.client_id] ??= {id:d.client_id,name:d.client_name,docs:0,issued:0,lost:0,debt:0};
      c.docs++; c.issued += t.issued; c.lost += t.lost; c.debt += debt;
      if (debt) (debtors[d.client_id] ??= {id:d.client_id,name:d.client_name,debt:0}).debt += debt;
    }
    return {months: Object.values(months).sort((a,b) => b.month.localeCompare(a.month)), lost: Object.values(lost).sort((a,b) => b.qty - a.qty).slice(0,10),
      debtors: Object.values(debtors).sort((a,b) => b.debt - a.debt), clients: Object.values(clients).sort((a,b) => b.docs - a.docs)};
  }
  const catalog = db => db.catalog.filter(c => !c.deleted).sort((a,b) => a.category - b.category || a.name.localeCompare(b.name));
  async function staffApi(action, a) {
    const db = load(), find = id => { const d = db.docs.find(d => d.id == id); if (!d) throw new Error('Документ не найден'); return d; };
    const done = async d => { write(KEY, db); return {doc: await view(d)}; };
    switch (action) {
      case 'me': return {role:'staff', catalog: catalog(db), clients: db.clients,
        docs: [...db.docs].reverse().map(d => ({...d, overdue: overdue(d), due: d.status.startsWith('closed') ? totals(d).due : 0}))};
      case 'photo': return {url: a.data};
      case 'cat.save': {
        const item = {category: num(a.category,'категория',0,10), name: String(a.name || '').trim(), sku: a.sku || '', unit: a.unit || 'шт', photo: a.photo || '',
          stock: num(a.stock,'остаток'), rent_price: num(a.rent_price,'аренда'), loss_price: num(a.loss_price,'утеря'), damage_price: num(a.damage_price,'повреждение')};
        if (!item.name) throw new Error('Введите название');
        a.id ? Object.assign(db.catalog.find(c => c.id == a.id), item) : db.catalog.push({id: ++db.seq, ...item});
        write(KEY, db); return {catalog: catalog(db)};
      }
      case 'cat.del': db.catalog.find(c => c.id == a.id).deleted = true; write(KEY, db); return {catalog: catalog(db)};
      case 'doc.create': {
        let client = db.clients.find(c => c.id == a.client_id);
        if (!client) { if (!a.client?.name?.trim()) throw new Error('Укажите клиента'); client = {id: ++db.seq, name: a.client.name.trim(), phone: a.client.phone || '', username: a.client.telegram || ''}; db.clients.push(client); }
        if (!a.due_date || a.due_date < a.issue_date) throw new Error('Проверьте даты: возврат не раньше выдачи');
        if (!a.items?.length) throw new Error('Выберите посуду');
        const items = a.items.map(x => { const c = db.catalog.find(c => c.id === x.id), qty = num(x.qty,'количество',1,1e6); move(db, c.id, -qty);
          return {id: ++db.seq, catalog_id: c.id, category: c.category, name: c.name, unit: c.unit, photo: c.photo, rent_price: c.rent_price, loss_price: c.loss_price, damage_price: c.damage_price, qty, got: null, good: 0, damaged: 0, received: false, damage_photo: ''}; })
          .sort((x,y) => x.category - y.category);
        const d = {id: db.docs.length + 1, token: crypto.randomUUID(), client_id: client.id, client_name: client.name, client_phone: client.phone, place: a.place || '',
          issue_date: a.issue_date, due_date: a.due_date, comment: a.comment || '', deposit: num(a.deposit,'залог'), status: 'pending', payments: [], items};
        db.docs.push(d); return done(d);
      }
      case 'doc.get': return {doc: await view(find(a.id))};
      case 'doc.cancel': { const d = find(a.id); if (d.status !== 'pending') throw new Error('Отменить можно только до приёмки'); d.items.forEach(i => move(db, i.catalog_id, i.qty)); d.status = 'cancelled'; return done(d); }
      case 'doc.manual': { const d = find(a.id); accept(db, d, Object.fromEntries(d.items.map(i => [i.id, i.qty])), 'отмечено складом'); return done(d); }
      case 'reply': {
        const m = /#r=([A-Za-z0-9_-]+)/.exec(a.text || ''); if (!m) throw new Error('Не вижу ответа клиента: вставьте сообщение целиком');
        const r = await unpack(m[1]), d = db.docs.find(d => d.token === r.t); if (!d) throw new Error('Этот ответ не от ваших документов');
        if (r.k === 'q') { d.asked = true; return done(d); }
        if (r.k === 'a') accept(db, d, r.i, d.client_name);
        else { if ((r.v || 0) !== (d.rev || 0) || !(d.reopen || d.status === 'with_client' && !d.answered)) { if (d.status !== 'pending') throw new Error('Клиент уже отметил возврат по этой выдаче. Изменить можно после кнопки «Разрешить клиенту изменить»'); }
          if (!['with_client','returned','closed','closed_debt'].includes(d.status)) throw new Error('Сначала вставьте ответ о приёмке');
          d.items.forEach(i => i.claimed = num(r.i[i.id], i.name, 0, i.got - i.good - i.damaged)); d.status = 'returned'; d.answered = true; d.reopen = d.asked = false; }
        return done(d);
      }
      case 'doc.reopen': { const d = find(a.id); if (!['with_client','returned','closed','closed_debt'].includes(d.status)) throw new Error('Сначала клиент должен принять посуду');
        d.rev = (d.rev || 0) + 1; d.reopen = true; d.asked = false; d.items.forEach(i => i.claimed = null); if (d.status === 'returned') d.status = 'with_client'; return done(d); }
      case 'doc.receive': {
        const d = find(a.id); if (!['with_client','returned','closed','closed_debt'].includes(d.status)) throw new Error('Сначала клиент должен принять посуду');
        for (const i of d.items) {
          const x = a.items.find(x => x.id === i.id), good = num(x.good, i.name), damaged = num(x.damaged, i.name);
          if (good + damaged > i.got) throw new Error(`«${i.name}»: целых и повреждённых больше, чем получено (${i.got})`);
          move(db, i.catalog_id, good - i.good);
          Object.assign(i, {good, damaged, received: true, claimed: null, damage_photo: x.damage_photo || ''});
        }
        d.status = 'closed'; d.answered = true; d.reopen = d.asked = false; restatus(d); return done(d);
      }
      case 'doc.pay': { const d = find(a.id); d.payments.push({amount: num(a.amount,'сумма',1), method: a.method}); restatus(d); return done(d); }
      case 'stats': return stats(db);
      case 'backup': return {text: JSON.stringify(db)};
      case 'restore': { let x; try { x = JSON.parse(a.text); } catch { throw new Error('Это не копия данных'); } if (!Array.isArray(x.docs) || !Array.isArray(x.catalog)) throw new Error('Это не копия данных'); write(KEY, x); return {ok:true}; }
    }
    throw new Error('Неизвестное действие');
  }
  window.isClient = !!hash;
  window.localApi = async (action, data) => (hash ? clientApi : staffApi)(action, data || {});
})();
