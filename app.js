'use strict';
const CATS = ['Тарелки','Чашки и пиалы','Бокалы и стаканы','Столовые приборы','Блюда и подносы','Кастрюли и казаны','Чайники и самовары','Скатерти и текстиль','Мебель (столы, стулья)','Декор','Другое'];
const COLORS = ['#137a7f','#d98324','#4f7ecb','#7d8894','#8a9a3b','#9a5b3c','#c9992b','#b0568f','#6d5bd0','#d0604a','#8c8c8c'];
const STATUS = {pending:'Ждёт приёмки',with_client:'У клиента',returned:'Возвращено, ждёт проверки',closed:'Закрыт',closed_debt:'Закрыт с долгом',cancelled:'Отменён'};
const METHODS = {cash:'Наличные',card:'Карта',transfer:'Перевод'};
const tg = window.Telegram?.WebApp;
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const money = n => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g,' ') + ' сум';
const dmy = s => String(s).slice(0,10).split('-').reverse().join('.');
const today = () => new Date(Date.now() + 5*3600e3).toISOString().slice(0,10);
const plus = (d,n) => new Date(Date.parse(d) + n*864e5).toISOString().slice(0,10);
const digits = v => String(v).replace(/\D/g,'');
const haptic = () => tg?.HapticFeedback?.impactOccurred?.('light');

let S = null, tab = 'docs', doc = null, form = null;
const pickQty = new Map();
const draft = {issue_date: today(), due_date: plus(today(),1)};
const filter = {status:'', client:'', q:''};

function toast(t) { const el = $('#toast'); el.textContent = t; el.classList.add('on'); clearTimeout(toast.t); toast.t = setTimeout(() => el.classList.remove('on'), 3200); }
const api = (action, data) => window.localApi(action, data);
/** Одна отправка за раз: двойное нажатие не создаёт два документа. */
let busy = false;
async function run(fn) {
  if (busy) return; busy = true; document.body.style.cursor = 'progress';
  try { await fn(); } catch (e) { toast(e.message); tg?.HapticFeedback?.notificationOccurred?.('error'); }
  finally { busy = false; document.body.style.cursor = ''; }
}
function armed(b) {
  if (b.dataset.armed) return true;
  const text = b.textContent; b.dataset.armed = 1; b.classList.add('armed'); b.textContent = 'Точно? Нажми ещё раз';
  setTimeout(() => { delete b.dataset.armed; b.classList.remove('armed'); b.textContent = text; }, 3000);
  return false;
}
async function refresh() { S = await api('me'); }

const thumb = url => url ? `<img class="thumb" src="${esc(url)}" alt="" loading="lazy">` : '<span class="thumb">🍽</span>';
const chip = d => `<span class="chip s-${d.status}">${STATUS[d.status]}</span>${d.overdue ? ' <span class="chip s-overdue">Просрочен возврат</span>' : ''}`;
const step = (name, v, label) => `<span class="step"><button type="button" data-step="-1" aria-label="меньше">−</button><input inputmode="numeric" data-f="${name}" value="${v}" aria-label="${label||name}"><button type="button" data-step="1" aria-label="больше">+</button></span>`;
function grouped(list, render) {
  let cat, n = 0, out = '';
  for (const i of list) { if (i.category !== cat) { cat = i.category; out += `<h2 style="color:${COLORS[cat]}">${CATS[cat]}</h2>`; } out += render(i, ++n); }
  return out;
}
function bar(label, fn, cls = 'main') {
  const f = $('#bar'); f.hidden = !label; if (!label) return;
  f.innerHTML = `<div class="in"><button class="${cls}">${esc(label)}</button></div>`; f.querySelector('button').onclick = fn;
}

function render() {
  const staff = S.role === 'staff';
  const tabs = staff ? [['docs','Документы'],['issue','Выдать'],['catalog','Каталог'],['stats','Итоги'],['backup','Копия']] : [['docs','Документ']];
  $('#tabs').innerHTML = tabs.map(([k,t]) => `<button data-tab="${k}" class="${tab===k && !doc?'on':''}">${t}</button>`).join('');
  bar();
  $('#title').textContent = doc ? `Выдача №${doc.id}` : 'Аренда посуды';
  if (doc) return renderDoc();
  if (form) return renderForm();
  ({docs:renderDocs, issue:renderIssue, catalog:renderCatalog, stats:renderStats, backup:renderBackup})[tab]();
}

/* ---------- Документы ---------- */
function renderDocs() {
  const staff = S.role === 'staff';
  const clients = [...new Map(S.docs.map(d => [d.client_id, d.client_name]))];
  $('#view').innerHTML = (staff ? `<div class="two"><select id="fs" aria-label="статус"><option value="">Все статусы</option>${Object.entries(STATUS).map(([k,v]) => `<option value="${k}">${v}</option>`).join('')}<option value="overdue">Просрочен возврат</option></select>
    <select id="fc" aria-label="клиент"><option value="">Все клиенты</option>${clients.map(([id,n]) => `<option value="${id}">${esc(n)}</option>`).join('')}</select></div>
    <label><input id="fq" type="search" placeholder="Поиск: № или клиент"></label>` : '') + '<div id="list"></div>'
    ;
  const list = () => {
    const q = filter.q.toLowerCase();
    const rows = S.docs.filter(d => (!filter.status || (filter.status === 'overdue' ? d.overdue : d.status === filter.status)) && (!filter.client || d.client_id == filter.client) && (!q || `№${d.id} ${d.client_name}`.toLowerCase().includes(q)));
    $('#list').innerHTML = rows.map(d => `<div class="row" data-doc="${d.id}" style="--c:${d.overdue || d.status==='closed_debt' ? 'var(--bad)' : 'var(--main)'}"><div class="line"><div class="grow"><b>№${d.id} · ${esc(d.client_name)}</b><div class="mute">${dmy(d.issue_date)} → ${dmy(d.due_date)}</div>${chip(d)}</div>${d.due ? `<b class="bad right">${money(d.due)}</b>` : ''}</div></div>`).join('') || '<p class="mute center">Документов нет</p>';
  };
  if (staff) { for (const [id,k] of [['#fs','status'],['#fc','client'],['#fq','q']]) { const el = $(id); el.value = filter[k]; el.oninput = () => { filter[k] = el.value; list(); }; } }
  list();
}

/* ---------- Выдача ---------- */
function issueBar() {
  let n = 0, m = 0; for (const q of pickQty.values()) if (q > 0) { n++; m += q; }
  bar(n ? `Выдать: ${n} позиций, ${m} шт` : '', submitIssue);
}
function pickRow(c, n) {
  const q = pickQty.get(c.id) || 0;
  return `<div class="row ${q?'sel':''}" style="--c:${COLORS[c.category]}" data-pick="${c.id}" data-max="${c.stock}" data-s="${esc(c.name.toLowerCase())}"><div class="line"><span class="num">${n}</span>${thumb(c.photo)}<div class="grow">${esc(c.name)}<div class="mute">на складе: ${c.stock}</div></div>${q ? step('qty', q, c.name) : ''}</div></div>`;
}
function renderIssue() {
  $('#view').innerHTML = `<div class="card">
    <label>Клиент<select data-d="client_id"><option value="">+ Новый клиент</option>${S.clients.map(c => `<option value="${c.id}">${esc(c.name)} ${esc(c.phone)}</option>`).join('')}</select></label>
    <div id="newc"><label>Имя<input data-d="name"></label><div class="two"><label>Телефон<input data-d="phone" type="tel" placeholder="+998"></label><label>Telegram<input data-d="telegram" placeholder="@username или ID"></label></div></div>
    <label>Мероприятие / адрес<input data-d="place"></label>
    <div class="two"><label>Дата выдачи<input data-d="issue_date" type="date"></label><label>Вернуть до<input data-d="due_date" type="date"></label></div>
    <label>Залог, сум<input data-d="deposit" inputmode="numeric"></label><label>Комментарий<textarea data-d="comment" rows="2"></textarea></label></div>
    <label><input id="search" type="search" placeholder="Поиск по каталогу"></label>
    ${grouped(S.catalog, pickRow) || '<p class="mute center">Сначала добавьте посуду во вкладке «Каталог»</p>'}`;
  document.querySelectorAll('[data-d]').forEach(el => { el.value = draft[el.dataset.d] || ''; el.oninput = () => { draft[el.dataset.d] = el.value; $('#newc').hidden = !!draft.client_id; }; });
  $('#newc').hidden = !!draft.client_id;
  $('#search').oninput = e => document.querySelectorAll('[data-pick]').forEach(r => r.hidden = !r.dataset.s.includes(e.target.value.toLowerCase()));
  issueBar();
}
function setPick(row, q) {
  const id = Number(row.dataset.pick), max = Number(row.dataset.max);
  if (q > max) { q = max; toast('На складе только ' + max); }
  q > 0 ? pickQty.set(id, q) : pickQty.delete(id);
  const c = S.catalog.find(x => x.id === id), num = row.querySelector('.num').textContent;
  row.outerHTML = pickRow(c, num); issueBar();
}
function submitIssue() {
  run(async () => {
    const items = [...pickQty].map(([id,qty]) => ({id,qty}));
    const {doc: d} = await api('doc.create', {...draft, client: {name: draft.name, phone: draft.phone, telegram: draft.telegram}, items});
    pickQty.clear(); for (const k of ['client_id','name','phone','telegram','place','comment','deposit']) delete draft[k];
    await refresh(); doc = d; tab = 'docs'; toast('Выдача создана'); render(); scrollTo(0,0);
  });
}

/* ---------- Документ ---------- */
function totalsCard(d) {
  const t = d.totals, staff = S.role === 'staff', pre = d.status.startsWith('closed') ? '' : 'Предварительно: ';
  const kv = (k,v,c='') => `<div class="kv ${c}"><span>${k}</span><b>${v}</b></div>`;
  return `<div class="card">${chip(d)}<div><b>${esc(d.client_name)}</b> ${esc(d.client_phone)}</div>
  <div class="mute">${d.place ? esc(d.place)+' · ' : ''}${dmy(d.issue_date)} → ${dmy(d.due_date)}${d.accepted_by ? ' · принял: '+esc(d.accepted_by) : ''}${d.comment ? '<br>'+esc(d.comment) : ''}</div>
  <div class="grid"><div><b>${t.issued}</b>Выдано</div><div><b>${t.got}</b>Принято</div><div><b>${t.returned}</b>Возвращено</div><div class="${t.lost?'bad':''}"><b class="${t.lost?'bad':''}">${t.lost}</b>Утеряно</div><div><b class="${t.damaged?'bad':''}">${t.damaged}</b>Повреждено</div></div>
  ${t.rent ? kv('Аренда', money(t.rent)) : ''}${kv('Штраф за утерю', money(t.lossFine), t.lossFine?'bad':'')}${kv('Штраф за повреждение', money(t.damageFine), t.damageFine?'bad':'')}
  ${t.deposit ? kv('Залог', money(t.deposit)) : ''}${t.paid ? kv('Оплачено ('+d.payments.map(p => METHODS[p.method].toLowerCase()).join(', ')+')', money(t.paid), 'good') : ''}
  ${t.refund ? kv(pre + (pre ? 'вернуть из залога' : 'Вернуть клиенту из залога'), money(t.refund), 'good') : kv(pre + (pre ? 'к оплате' : 'ИТОГО К ОПЛАТЕ'), money(t.due), t.due?'bad':'')}
  ${staff && d.status !== 'cancelled' ? `<div class="btns"><button data-act="payform">Отметить оплату</button><button data-act="send">Отправить акт</button></div>
  <div id="act" hidden></div><div id="pay" hidden><div class="two"><label>Сумма<input id="amount" inputmode="numeric" value="${t.due || ''}"></label><label>Способ<select id="method">${Object.entries(METHODS).map(([k,v]) => `<option value="${k}">${v}</option>`).join('')}</select></label></div><button class="ok" data-act="pay">Сохранить оплату</button></div>` : ''}</div>`;
}
function shareRow(text, phone) {
  return `<div class="btns"><a class="btn" target="_blank" rel="noopener" data-tg href="https://t.me/share/url?url=${encodeURIComponent(' ')}&text=${encodeURIComponent(text)}">Telegram</a>
  <a class="btn" target="_blank" rel="noopener" href="https://wa.me/${digits(phone || '')}?text=${encodeURIComponent(text)}">WhatsApp</a><button data-act="copy" data-text="${esc(text)}">Копировать</button></div>`;
}
function actText(d) {
  const t = d.totals;
  let s = `Акт по выдаче №${d.id}\n${d.client_name} ${d.client_phone}\n${dmy(d.issue_date)} → ${dmy(d.due_date)} · ${STATUS[d.status]}\n`, cat;
  d.items.forEach((i,n) => {
    if (i.category !== cat) { cat = i.category; s += `\n${CATS[cat]}\n`; }
    const lost = i.received ? i.got - i.good - i.damaged : 0;
    s += `${n+1}. ${i.name}: выдано ${i.qty}, принято ${i.got ?? '—'}` + (i.received ? `, целым ${i.good}` : '') + (i.damaged ? `, повреждено ${i.damaged} = ${money(i.damaged*i.damage_price)}` : '') + (lost ? `, утеряно ${lost} = ${money(lost*i.loss_price)}` : '') + '\n';
  });
  s += `\nВыдано ${t.issued} · Принято ${t.got} · Возвращено ${t.returned} · Утеряно ${t.lost} · Повреждено ${t.damaged}\n` + (t.rent ? `Аренда: ${money(t.rent)}\n` : '')
    + `Штраф за утерю: ${money(t.lossFine)}\nШтраф за повреждение: ${money(t.damageFine)}\n` + (t.deposit ? `Залог: ${money(t.deposit)}\n` : '') + `Оплачено: ${money(t.paid)}\n`
    + (d.status.startsWith('closed') ? '' : 'Возврат ещё не принят, суммы предварительные.\n')
    + (t.refund ? `Вернуть клиенту из залога: ${money(t.refund)}` : `ИТОГО К ОПЛАТЕ: ${money(t.due)}`);
  return s;
}
const head = (i,n,right) => `<div class="line"><span class="num">${n}</span>${thumb(i.photo)}<div class="grow">${esc(i.name)}<div class="mute">${right}</div></div></div>`;
function docMode() {
  const d = doc, staff = S.role === 'staff';
  if (staff) return d.status === 'returned' || (d.status === 'with_client' && d.receiving) || d.receiving ? 'receive' : 'view';
  if (d.status === 'pending') return 'accept';
  return d.returning ? 'return' : 'view';
}
function renderDoc() {
  const d = doc, staff = S.role === 'staff', mode = docMode(), t = d.totals;
  const rows = grouped(d.items, (i,n) => {
    const got = i.got ?? i.qty, lost = i.received ? got - i.good - i.damaged : 0, style = `style="--c:${COLORS[i.category]}" data-item="${i.id}"`;
    if (mode === 'accept') return `<div class="row" ${style} data-qty="${i.qty}">${head(i,n,'выдано: '+i.qty)}<div class="field"><label class="line"><input type="checkbox" data-f="check" style="width:22px;height:22px"> получил</label><span class="mute">фактически:</span>${step('got', i.qty, i.name)}</div></div>`;
    if (mode === 'return') { const max = got - i.good - i.damaged; return `<div class="row" ${style} data-max="${max}" data-back data-loss="${i.loss_price}">${head(i,n,`у вас: ${max}`)}<div class="field"><span>Возвращаю</span>${step('qty', max, i.name)}</div>${max ? '<div class="calc"></div><div class="btns"><button type="button" class="danger" data-act="lost">Утеряно всё (вернуть 0)</button></div>' : ''}</div>`; }
    if (mode === 'receive') {
      const dm = i.damaged, good = i.claimed != null ? Math.min(got - dm, i.good + i.claimed) : i.received ? i.good : got - dm;
      return `<div class="row" ${style} data-got="${got}" data-loss="${i.loss_price}" data-dmg="${i.damage_price}">${head(i,n,`получено: ${got}${i.claimed != null ? ` · клиент отдаёт: ${i.claimed}` : ''}`)}
      <div class="field"><span>Принято целым</span>${step('good', good, i.name+' целым')}</div><div class="field"><span>Повреждено</span>${step('damaged', dm, i.name+' повреждено')}</div>
      <div class="calc"></div><div class="field"><label class="mute">Фото повреждения<input type="file" accept="image/*" data-damage></label>${i.damage_photo ? thumb(i.damage_photo) : ''}</div><input type="hidden" data-f="damage_photo" value="${esc(i.damage_photo)}"></div>`;
    }
    let info = `выдано: ${i.qty}` + (i.got != null ? ` · принято: ${i.got}` : '') + (i.received ? ` · целым: ${i.good}` : '');
    if (lost) info += `<br><span class="bad">Утеряно ${lost} ${i.unit} × ${money(i.loss_price)} = ${money(lost*i.loss_price)}</span>`;
    if (i.damaged) info += `<br><span class="bad">Повреждено ${i.damaged} × ${money(i.damage_price)} = ${money(i.damaged*i.damage_price)}</span>`;
    if (i.claimed != null) { const gone = got - i.good - i.damaged - i.claimed; info += ` · отдаёт: ${i.claimed}`; if (gone > 0) info += `<br><span class="bad">Отмечено утерянным ${gone} ${i.unit} × ${money(i.loss_price)} = ${money(gone*i.loss_price)}</span>`; }
    if (i.damage_photo) info += `<br><a href="${esc(i.damage_photo)}" target="_blank" rel="noopener">фото повреждения</a>`;
    return `<div class="row ${i.got != null && i.got !== i.qty ? 'diff' : ''}" ${style}>${head(i,n,info)}</div>`;
  });
  let extra = '';
  if (staff && ['pending','with_client','returned'].includes(d.status) && mode === 'view' || staff && d.status === 'returned') {
    extra = `<div class="card"><b>Отправить клиенту</b><div class="mute">По ссылке открывается только этот документ.</div>${shareRow(`Выдача посуды №${d.id}: откройте, проверьте и пришлите ответ\n${d.share}`, d.client_phone)}
      <label>Ответ клиента<textarea id="reply" rows="2" placeholder="Вставьте сюда сообщение клиента"></textarea></label><div class="btns"><button class="main" data-act="reply">Принять ответ</button></div>
      ${d.status === 'pending' ? '<div class="btns"><button data-act="manual">Клиент принял всё (отметить самому)</button><button class="danger" data-act="cancel">Отменить выдачу</button></div>' : ''}</div>`;
  }
  if (staff && mode === 'view' && (d.asked || d.status === 'returned' || (d.status.startsWith('closed') && t.lost))) extra = `<div class="card">${d.asked ? '<b class="bad">Клиент просит разрешить изменить отметку</b>' : '<b>Отметка клиента закрыта</b>'}<div class="btns"><button data-act="reopen">Разрешить клиенту изменить</button></div></div>` + extra;
  if (staff && d.reopen && mode === 'view') extra = `<div class="card"><b>Разрешено. Отправьте клиенту новую ссылку</b>${shareRow(`Можно изменить отметку по выдаче №${d.id}\n${d.share}`, d.client_phone)}<label>Ответ клиента<textarea id="reply" rows="2" placeholder="Вставьте сюда сообщение клиента"></textarea></label><div class="btns"><button class="main" data-act="reply">Принять ответ</button></div></div>` + (d.status === 'with_client' ? '' : extra);
  if (staff && ['with_client','closed','closed_debt'].includes(d.status) && mode === 'view') extra += `<div class="btns"><button data-act="receive">${d.status === 'with_client' ? 'Приёмка возврата' : 'Повторная приёмка'}</button></div>`;
  if (!staff && d.reply && mode !== 'return' && !d.reopen) extra = `<div class="card"><b>Отправьте ответ складу</b><div class="mute">Без этого склад не увидит вашу отметку.</div>${shareRow(`Ответ по выдаче №${d.id}\n${d.reply}`)}</div>`;
  if (!staff && !d.canReturn && (d.status === 'returned' || d.status.startsWith('closed'))) extra += `<div class="card"><b>Отметка сохранена</b><div class="mute">Изменить можно только с разрешения склада.</div><div class="btns"><button data-act="ask">Попросить изменить</button></div><div id="ask"></div></div>`;
  $('#view').innerHTML = `<div class="btns"><button data-act="back" ${staff ? '' : 'hidden'}>← Назад</button></div>${totalsCard(d)}${extra}${mode==='receive'?'<h2>Приёмка возврата</h2>':''}${rows}`;
  if (mode === 'accept') { document.querySelectorAll('[data-item]').forEach(recalc); acceptBar(); }
  else if (mode === 'return') { document.querySelectorAll('[data-item]').forEach(recalc); returnBar(); }
  else if (mode === 'receive') { document.querySelectorAll('[data-item]').forEach(recalc); bar('Принял возврат', () => send('doc.receive', 'Возврат принят'), 'ok'); }
  else if (!staff && d.canReturn) bar('Вернуть', () => { doc.returning = true; render(); });
}
function acceptBar() {
  const diff = [...document.querySelectorAll('[data-item]')].some(r => Number(r.querySelector('[data-f=got]').value) !== Number(r.dataset.qty));
  bar(diff ? 'Принял с расхождениями' : 'Принял: всё', () => {
    if ([...document.querySelectorAll('[data-f=check]')].some(c => !c.checked)) return toast('Отметьте «получил» у каждой строки (0 — если не получили)');
    send('doc.accept', 'Приёмка подтверждена');
  }, diff ? 'main' : 'ok');
}
function returnBar() {
  let lost = 0; for (const r of document.querySelectorAll('[data-back]')) lost += Number(r.dataset.max) - Number(r.querySelector('[data-f=qty]').value);
  bar(lost ? `Отправить: утеряно ${lost} шт` : 'Отдал складу', e => { if (armed(e.currentTarget)) send('doc.return', 'Отправлено складу'); }, lost ? 'main lostbar' : 'main');
}
function recalc(row) {
  const v = f => Number(row.querySelector(`[data-f=${f}]`)?.value || 0);
  if (row.dataset.qty) row.classList.toggle('diff', v('got') !== Number(row.dataset.qty));
  if ('back' in row.dataset && row.querySelector('.calc')) {
    const lost = Number(row.dataset.max) - v('qty'), l = Number(row.dataset.loss);
    row.querySelector('.calc').innerHTML = lost ? `<span class="bad">Утеряно ${lost} шт × ${money(l)} = ${money(lost*l)}</span>` : '<span class="good">Всё возвращаете</span>';
    row.classList.toggle('diff', lost > 0);
  }
  if (row.dataset.got) {
    const lost = Number(row.dataset.got) - v('good') - v('damaged'), l = Number(row.dataset.loss), dm = Number(row.dataset.dmg);
    row.querySelector('.calc').innerHTML = (lost < 0 ? '<span class="bad">Больше, чем получено</span>' : lost ? `<span class="bad">Утеряно ${lost} шт × ${money(l)} = ${money(lost*l)}</span>` : '<span class="good">Всё на месте</span>')
      + (v('damaged') ? `<br><span class="bad">Повреждено ${v('damaged')} × ${money(dm)} = ${money(v('damaged')*dm)}</span>` : '');
    row.classList.toggle('diff', lost !== 0 || v('damaged') > 0);
  }
}
function send(action, done) {
  run(async () => {
    const items = [...document.querySelectorAll('[data-item]')].map(r => { const o = {id: Number(r.dataset.item)}; r.querySelectorAll('[data-f]').forEach(el => { if (el.type !== 'checkbox') o[el.dataset.f] = el.value; }); return o; });
    const res = await api(action, {id: doc.id, items});
    if (window.isClient) done = 'Теперь отправьте ответ складу';
    await refresh(); doc = res.doc; toast(done); tg?.HapticFeedback?.notificationOccurred?.('success'); render(); scrollTo(0,0);
  });
}
async function openDoc(id) { await run(async () => { doc = (await api('doc.get', {id})).doc; render(); scrollTo(0,0); }); }

/* ---------- Каталог ---------- */
function renderCatalog() {
  $('#view').innerHTML = `<label><input id="search" type="search" placeholder="Поиск по названию или артикулу"></label>` + (grouped(S.catalog, (c,n) =>
    `<div class="row" style="--c:${COLORS[c.category]}" data-edit="${c.id}" data-s="${esc((c.name+' '+c.sku).toLowerCase())}"><div class="line"><span class="num">${n}</span>${thumb(c.photo)}<div class="grow">${esc(c.name)}<div class="mute">утеря ${money(c.loss_price)}${c.rent_price ? ' · аренда '+money(c.rent_price) : ''}</div></div><b class="right">${c.stock} ${c.unit}</b></div></div>`) || '<p class="mute center">Каталог пуст</p>');
  $('#search').oninput = e => document.querySelectorAll('[data-edit]').forEach(r => r.hidden = !r.dataset.s.includes(e.target.value.toLowerCase()));
  bar('+ Добавить посуду', () => { form = {category:0, unit:'шт', photo:''}; render(); scrollTo(0,0); });
}
function renderForm() {
  const f = form, inp = (k,label,num) => `<label>${label}<input data-c="${k}" ${num?'inputmode="numeric"':''} value="${esc(f[k] ?? '')}"></label>`;
  $('#view').innerHTML = `<div class="btns"><button data-act="back">← Назад</button></div><div class="card">
  <div class="line"><span id="preview">${thumb(f.photo)}</span><div class="grow"><label>Снять фото<input type="file" accept="image/*" capture="environment" data-photo></label><label>Из галереи<input type="file" accept="image/*" data-photo></label></div></div>
  ${inp('name','Название')}<label>Категория<select data-c="category">${CATS.map((c,i) => `<option value="${i}">${c}</option>`).join('')}</select></label>
  <div class="two">${inp('sku','Артикул (необязательно)')}<label>Единица<select data-c="unit"><option value="шт">шт</option><option value="компл">комплект</option></select></label>
  ${inp('stock','Остаток на складе',1)}${inp('rent_price','Аренда за шт, сум',1)}${inp('loss_price','Цена за УТЕРЮ, сум',1)}${inp('damage_price','За повреждение, сум',1)}</div>
  ${f.id ? '<div class="btns"><button class="danger" data-act="delete">Удалить позицию</button></div>' : ''}</div>`;
  document.querySelectorAll('[data-c]').forEach(el => { if (el.tagName === 'SELECT') el.value = f[el.dataset.c]; el.oninput = () => f[el.dataset.c] = el.value; });
  bar('Сохранить', () => run(async () => {
    S.catalog = (await api('cat.save', f)).catalog; form = null; toast('Сохранено'); render();
  }));
}
/** Фото хранится в самом телефоне, поэтому сжимаем сильно. */
async function upload(file) {
  const url = URL.createObjectURL(file), img = new Image(); img.src = url; await img.decode();
  const k = Math.min(1, 480 / Math.max(img.width, img.height)), c = document.createElement('canvas');
  c.width = Math.round(img.width*k); c.height = Math.round(img.height*k);
  const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0,0,c.width,c.height); x.drawImage(img,0,0,c.width,c.height); URL.revokeObjectURL(url);
  return (await api('photo', {data: c.toDataURL('image/jpeg', .7)})).url;
}

/* ---------- Итоги и склад ---------- */
function renderStats() {
  $('#view').innerHTML = '<p class="mute center">Считаю…</p>';
  run(async () => {
    const s = await api('stats'); if (tab !== 'stats' || doc) return;
    const kv = (k,v) => `<div class="kv"><span>${k}</span><b>${v}</b></div>`;
    $('#view').innerHTML = s.months.map(m => `<div class="card"><h2 style="margin-top:0">${m.month.split('-').reverse().join('.')}</h2>${kv('Выдач',m.docs)}${kv('Выдано / возвращено',`${m.issued} / ${m.returned} шт`)}${kv('Аренда',money(m.rent))}${kv('Штрафы за утерю',money(m.lossFine))}${kv('Штрафы за повреждения',money(m.damageFine))}${kv('Оплачено',money(m.paid))}${kv('Долг',money(m.debt))}<div class="btns"><button data-month="${m.month}">Отправить итог месяца</button></div><div data-out="${m.month}"></div></div>`).join('')
      + '<h2>Что пропадает чаще всего</h2>' + (s.lost.map(x => `<div class="card">${kv(esc(x.name), `${x.qty} шт · ${money(x.sum)}`)}</div>`).join('') || '<p class="mute">Потерь нет</p>')
      + '<h2>Должники</h2>' + (s.debtors.map(x => `<div class="card" data-client="${x.id}">${kv(esc(x.name), `<span class="bad">${money(x.debt)}</span>`)}</div>`).join('') || '<p class="mute">Долгов нет</p>')
      + '<h2>История по клиентам</h2>' + s.clients.map(c => `<div class="card" data-client="${c.id}">${kv(esc(c.name), `${c.docs} выдач ›`)}<div class="mute">${c.issued} шт выдано · ${c.lost} утеряно</div></div>`).join('');
  });
}
function renderBackup() {
  $('#view').innerHTML = `<div class="card"><b>Все данные лежат только в этом телефоне.</b><div class="mute">Раз в неделю копируйте их и отправляйте себе в «Избранное».</div><div class="btns"><button data-act="backup">Скопировать копию данных</button></div>
  <label>Восстановить из копии<textarea id="restore" rows="3"></textarea></label><div class="btns"><button class="danger" data-act="restore">Заменить данные копией</button></div></div>`;
}

/* ---------- События ---------- */
document.addEventListener('click', e => {
  const t = e.target, el = s => t.closest(s);
  const share = el('a[data-tg]');
  if (share && tg?.openTelegramLink && tg.initData) { e.preventDefault(); tg.openTelegramLink(share.href); return; }
  if (el('#bar') || el('a') || el('label')) return;
  let x;
  if ((x = el('[data-tab]'))) { tab = x.dataset.tab; doc = form = null; render(); scrollTo(0,0); return; }
  if ((x = el('[data-step]'))) {
    haptic(); const input = x.parentElement.querySelector('input'); input.value = Math.max(0, Number(input.value) + Number(x.dataset.step)); return changed(input);
  }
  if (el('input') || el('select')) return;
  if ((x = el('[data-pick]'))) { if (!pickQty.has(Number(x.dataset.pick))) { haptic(); setPick(x, 1); } return; }
  if ((x = el('[data-doc]'))) return openDoc(Number(x.dataset.doc));
  if ((x = el('[data-edit]'))) { form = {...S.catalog.find(c => c.id == x.dataset.edit)}; render(); scrollTo(0,0); return; }
  if ((x = el('[data-client]'))) { filter.client = x.dataset.client; filter.status = filter.q = ''; tab = 'docs'; render(); return; }
  if ((x = el('[data-month]'))) return run(async () => {
    const m = (await api('stats')).months.find(m => m.month === x.dataset.month);
    $(`[data-out="${m.month}"]`).innerHTML = shareRow(`Итоги ${m.month.split('-').reverse().join('.')}\nВыдач: ${m.docs}\nВыдано: ${m.issued} шт · возвращено: ${m.returned} шт\nАренда: ${money(m.rent)}\nШтрафы за утерю: ${money(m.lossFine)}\nЗа повреждения: ${money(m.damageFine)}\nОплачено: ${money(m.paid)}\nДолг: ${money(m.debt)}`);
  });
  if (!(x = el('[data-act]'))) return;
  const a = x.dataset.act;
  if (a === 'back') { run(async () => { if (form) form = null; else { doc = null; await refresh(); } render(); }); }
  else if (a === 'payform') $('#pay').hidden = !$('#pay').hidden;
  else if (a === 'pay') run(async () => { doc = (await api('doc.pay', {id: doc.id, amount: digits($('#amount').value), method: $('#method').value})).doc; toast('Оплата отмечена'); render(); });
  else if (a === 'send') { $('#act').hidden = false; $('#act').innerHTML = shareRow(actText(doc), doc.client_phone); }
  else if (a === 'reply') run(async () => { doc = (await api('reply', {text: $('#reply').value})).doc; await refresh(); toast(doc.asked ? `Клиент просит изменить: выдача №${doc.id}` : `Ответ принят: выдача №${doc.id}`); render(); scrollTo(0,0); });
  else if (a === 'manual') { if (armed(x)) run(async () => { doc = (await api('doc.manual', {id: doc.id})).doc; await refresh(); render(); }); }
  else if (a === 'backup') run(async () => { const {text} = await api('backup'); try { await navigator.clipboard.writeText(text); toast('Копия в буфере обмена'); } catch { $('#restore').value = text; $('#restore').select(); toast('Скопируйте текст из поля'); } });
  else if (a === 'restore') { if (armed(x)) run(async () => { await api('restore', {text: $('#restore').value}); await refresh(); toast('Восстановлено'); tab = 'docs'; render(); }); }
  else if (a === 'ask') run(async () => { const {text} = await api('doc.ask'); $('#ask').innerHTML = shareRow(text); });
  else if (a === 'reopen') { if (armed(x)) run(async () => { doc = (await api('doc.reopen', {id: doc.id})).doc; await refresh(); render(); scrollTo(0,0); }); }
  else if (a === 'receive') { doc.receiving = true; render(); }
  else if (a === 'lost') { const input = x.closest('[data-item]').querySelector('[data-f=qty]'); input.value = 0; changed(input); }
  else if (a === 'copy') navigator.clipboard.writeText(x.dataset.text).then(() => toast('Скопировано'), () => toast('Не удалось скопировать'));
  else if (a === 'cancel') { if (armed(x)) run(async () => { doc = (await api('doc.cancel', {id: doc.id})).doc; await refresh(); render(); }); }
  else if (a === 'delete') { if (armed(x)) run(async () => { S.catalog = (await api('cat.del', {id: form.id})).catalog; pickQty.delete(form.id); form = null; render(); }); }

});
function changed(input) {
  input.value = Number(digits(input.value)) || 0;
  const pick = input.closest('[data-pick]');
  if (pick) return setPick(pick, Number(input.value));
  const row = input.closest('[data-item]'); if (!row) return;
  if (row.dataset.max && Number(input.value) > Number(row.dataset.max)) input.value = row.dataset.max;
  recalc(row); if (row.dataset.qty) acceptBar(); if ('back' in row.dataset) returnBar();
}
document.addEventListener('change', e => {
  const t = e.target;
  if (t.matches('.step input')) changed(t);
  if (t.matches('[data-photo]') && t.files[0]) run(async () => { toast('Загружаю фото…'); form.photo = await upload(t.files[0]); $('#preview').innerHTML = thumb(form.photo); toast('Фото добавлено'); });
  if (t.matches('[data-damage]') && t.files[0]) run(async () => { const row = t.closest('[data-item]'); row.querySelector('[data-f=damage_photo]').value = await upload(t.files[0]); toast('Фото добавлено'); });
});
document.addEventListener('focusin', e => { if (e.target.matches('.step input')) e.target.select(); });

(function start() {
  tg?.ready(); tg?.expand();
  const theme = () => document.documentElement.dataset.theme = tg?.initData ? tg.colorScheme : (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  theme(); tg?.onEvent?.('themeChanged', theme);
  refresh().then(() => { render(); if (S.open) openDoc(S.open); }).catch(e => $('#view').innerHTML = `<p class="center">${esc(e.message)}</p>`);
})();
