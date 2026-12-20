// 班级论坛前端：纯静态，只调后端 API
const API = (window.FORUM_API || '').replace(/\/$/, '');
let token = localStorage.getItem('forum_token') || '';
let me = null, unread = 0, isAdmin = false;
let state = { tab: 'home', detail: null, userPage: null, profileTab: 'posts', searchQuery: '', searchTab: 'posts' };

const $ = (s, root = document) => root.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const js = (s) => String(s ?? '').replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// ---------- 提交锁：防止点一次发两次、连发几十遍 ----------
const _busy = new Set();
function lock(key) { if (_busy.has(key)) return false; _busy.add(key); return true; }
function unlock(key) { _busy.delete(key); }

function fmtTime(s) {
  if (!s) return '';
  const d = new Date(s), diff = (Date.now() - d.getTime()) / 1000;
  if (diff < 60) return '刚刚';
  if (diff < 3600) return `${Math.floor(diff / 60)} 分钟前`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} 小时前`;
  if (diff < 2592000) return `${Math.floor(diff / 86400)} 天前`;
  return d.toLocaleDateString('zh-CN');
}
function colorOf(name) {
  const colors = ['#2563eb', '#0891b2', '#7c3aed', '#db2777', '#ea580c', '#16a34a', '#4f46e5'];
  let h = 0;
  for (const ch of String(name)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return colors[h % colors.length];
}
// 图片加载失败时回退为字母头像，避免出现裂图
function avatarFallback(el, name, size, color) {
  if (el.dataset.fallback) return; // 防止 onerror 循环
  el.dataset.fallback = '1';
  const span = document.createElement('span');
  span.className = el.className;
  span.style.cssText = `width:${size}px;height:${size}px;background:${color}`;
  if (el.getAttribute('onclick')) span.setAttribute('onclick', el.getAttribute('onclick'));
  if (el.style.cursor) span.style.cursor = el.style.cursor;
  span.textContent = String(name || '?').slice(0, 1);
  el.replaceWith(span);
}
function avatar(user, size = 40, clickable = true) {
  const name = user?.nickname || '?';
  const canClick = clickable && !!user?.id;
  const id = canClick ? ` onclick="event.stopPropagation();openUser('${js(user.id)}')" style="cursor:pointer"` : '';
  const cls = canClick ? 'avatar clickable' : 'avatar';
  const color = colorOf(name);
  if (user?.avatar) {
    const onerror = `onerror="avatarFallback(this,'${js(name)}',${size},'${color}')"`;
    return `<img class="${cls}" style="width:${size}px;height:${size}px"${id} src="${esc(user.avatar)}" ${onerror} alt="">`;
  }
  return `<span class="${cls}" style="width:${size}px;height:${size}px;background:${color}"${id}>${esc(name.slice(0, 1))}</span>`;
}
// 名称旁：管理员标识 + 金标 V
function badges(user) {
  let h = '';
  if (user?.isAdmin) h += '<span class="badge-admin">管理员</span>';
  if (user?.gold) h += `<span class="badge-gold" title="${esc(user.gold)}">V <i>${esc(user.gold)}</i></span>`;
  return h;
}
function excerpt(text, n = 90) {
  const t = String(text || '').replace(/^\[[^\]]*\]\s*/, '').replace(/!\[[^\]]*\]\([^)]*\)/g, '[图片]').replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n) + '……' : t;
}
function renderBody(text) {
  let t = esc(text);
  t = t.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, '<img src="$2" alt="$1" loading="lazy">');
  t = t.replace(/(^|\s)@([A-Za-z0-9_\u4e00-\u9fa5]{1,20})/g, '$1<span class="at">@$2</span>');
  return t.replace(/\n/g, '<br>');
}

async function api(path, opts = {}) {
  const headers = { ...(opts.headers || {}) };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (opts.body && !(opts.body instanceof FormData)) headers['Content-Type'] = 'application/json';
  const res = await fetch(API + path, { ...opts, headers });
  let data = {};
  try { data = await res.json(); } catch (e) { /* ignore */ }
  if (!res.ok) {
    if (res.status === 401 && path !== '/api/login') logoutLocal();
    throw new Error(data.error || `请求失败 (${res.status})`);
  }
  return data;
}
function logoutLocal() {
  token = ''; me = null; unread = 0; isAdmin = false;
  try { dmCurrent = null; groupCurrent = null; pendingLike = null; } catch (e) {}
  localStorage.removeItem('forum_token');
}

function renderHeader() {
  $('#userArea').innerHTML = me
    ? `${avatar(me, 32, false)}<span>${esc(me.nickname)}</span>${badges(me)}`
    : `<button class="btn-ghost" onclick="showAuth()">登录 / 注册</button>`;
  document.querySelectorAll('#nav button').forEach((b) => b.classList.toggle('active', b.dataset.tab === state.tab));
  const badge = $('#badge');
  badge.textContent = unread > 99 ? '99+' : unread;
  badge.hidden = unread === 0;
}
function go(tab) { state.tab = tab; state.detail = null; state.userPage = null; render(); }
function needLogin() {
  $('#main').innerHTML = `<div class="empty">这个功能需要先登录<br><br><button class="btn primary" onclick="showAuth()">登录 / 注册</button></div>`;
}
function requireLogin() { if (!me) { showAuth(); return false; } return true; }

async function render() {
  // 进入"我的"页前刷新登录态，确保金标/管理员/头像等审核后的变化立即显示
  if (me && state.tab === 'profile' && !state.detail && !state.userPage) {
    try {
      const info = await api('/api/me');
      me = info.user; unread = info.unread; isAdmin = info.isAdmin;
    } catch (e) { /* 保持原状态 */ }
  }
  renderHeader();
  const main = $('#main');
  main.innerHTML = '<div class="loading">加载中…</div>';
  try {
    if (state.userPage) return renderUserPage(state.userPage);
    if (state.detail) return renderDetail(state.detail);
    if (state.tab === 'home') return renderHome();
    if (state.tab === 'search') return renderSearch();
    if (state.tab === 'post') return renderCompose();
    if (state.tab === 'messages') return renderMessages();
    if (state.tab === 'dm') return renderDm();
    if (state.tab === 'bottle') return renderBottle();
    if (state.tab === 'profile') return renderProfile();
    if (state.tab === 'help') return renderHelp();
  } catch (e) {
    main.innerHTML = `<div class="empty">${esc(e.message)}<br><br><button class="btn" onclick="render()">重试</button></div>`;
  }
}
function postCard(p, size = 38) {
  return `<article class="card post-card" onclick="openPost(${p.number})">
    <div class="post-meta">
      ${avatar(p.author, size)}
      <div><b>${esc(p.author?.nickname || '匿名')}${badges(p.author)}</b><span>${fmtTime(p.createdAt)} · ${p.commentCount} 条评论</span></div>
    </div>
    <h2 class="post-title">${p.pinned ? '<span class="pin-tag">置顶</span>' : ''}${esc(p.title)}</h2>
    <p class="post-excerpt">${esc(excerpt(p.body))}</p>
    <div class="post-foot"><span class="${p.liked ? 'liked' : ''}">${p.liked ? '♥' : '♡'} ${p.likeCount}</span><span>💬 ${p.commentCount}</span></div>
  </article>`;
}

// ---------- 首页 ----------
async function renderHome() {
  const { posts } = await api('/api/posts');
  $('#main').innerHTML = `
    <div class="page-head"><h1>最新帖子</h1><button class="btn primary" onclick="go('post')">发新帖</button></div>
    ${posts.length ? posts.map((p) => postCard(p)).join('') : '<div class="empty">还没有帖子，来发第一帖吧</div>'}`;
}

// ---------- 帖子详情 / 评论树 ----------
async function openPost(number) { state.detail = number; state.userPage = null; render(); }
function buildCommentTree(comments) {
  const map = new Map(), roots = [];
  comments.forEach((c) => { c._children = []; map.set(c.nodeId, c); });
  comments.forEach((c) => {
    if (c.replyTo && map.has(c.replyTo)) map.get(c.replyTo)._children.push(c);
    else roots.push(c);
  });
  return roots;
}
function renderCommentNode(c, number, admin) {
  const who = c.author?.nickname || '匿名';
  const canDel = admin || (me && c.author && me.id === c.author.id);
  return `<div class="comment-card ${c.pinned ? 'pinned' : ''}">
    <div class="post-meta">
      ${avatar(c.author, 34)}
      <div><b>${esc(who)}${badges(c.author)}</b><span>${fmtTime(c.createdAt)}${c.replyTo ? ' · 回复' : ''}${c.pinned ? ' · <span class="pin-tag">置顶</span>' : ''}</span></div>
      <button class="btn-like ${c.liked ? 'on' : ''}" data-like-type="comment" data-like-id="${js(c.nodeId)}" style="margin-left:auto" onclick="doLike('comment', '${js(c.nodeId)}', this)">${c.liked ? '♥' : '♡'} ${c.likeCount}</button>
      <button class="btn-ghost" onclick="showReply('${number}', '${js(c.nodeId)}', '${js(who)}')">回复</button>
      ${admin ? `<button class="btn-ghost" onclick="doPin('comment', '${js(c.nodeId)}', ${!!c.pinned})">${c.pinned ? '取消置顶' : '置顶'}</button>` : ''}
      ${canDel ? `<button class="btn-ghost danger" onclick="doRemove('comment', '${js(c.nodeId)}')">删除</button>` : ''}
    </div>
    <div class="comment-body">${renderBody(c.body)}</div>
    <div class="reply-slot" id="reply-${c.nodeId}"></div>
    ${c._children.length ? `<div class="comment-children">${c._children.map((x) => renderCommentNode(x, number, admin)).join('')}</div>` : ''}
  </div>`;
}
async function renderDetail(number) {
  const { post, comments, following, isAdmin: admin } = await api(`/api/posts/${number}`);
  const roots = buildCommentTree(comments);
  const canDel = admin || (me && post.author && me.id === post.author.id);
  $('#main').innerHTML = `
    <button class="back" onclick="go('home')">← 返回首页</button>
    <article class="card ${post.pinned ? 'pinned' : ''}">
      <div class="post-meta">
        ${avatar(post.author, 46)}
        <div><b>${esc(post.author?.nickname || '匿名')}${badges(post.author)}</b><span>${fmtTime(post.createdAt)}</span></div>
        ${post.author && me && me.id === post.author.id ? '<span class="self-tag" style="margin-left:auto">这是你发的帖</span>'
          : post.author ? `<button class="btn" style="margin-left:auto" onclick="doFollow('${js(post.author.id)}', this)">${following ? '已关注' : '+ 关注'}</button>` : ''}
        ${admin ? `<button class="btn-ghost" onclick="doPin('discussion', '${post.number}', ${!!post.pinned})">${post.pinned ? '取消置顶' : '置顶'}</button>` : ''}
        ${canDel ? `<button class="btn-ghost danger" onclick="doRemove('discussion', '${post.number}')">删除</button>` : ''}
      </div>
      <h1 class="detail-title">${post.pinned ? '<span class="pin-tag">置顶</span>' : ''}${esc(post.title)}</h1>
      <div class="detail-body">${renderBody(post.body)}</div>
      <div class="actions">
        <button class="btn-like ${post.liked ? 'on' : ''}" data-like-type="discussion" data-like-id="${post.number}" onclick="doLike('discussion', '${post.number}', this)">${post.liked ? '♥' : '♡'} ${post.likeCount}</button>
      </div>
    </article>
    <h3 class="sec-title">评论 (${comments.length})</h3>
    <div class="card comment-box">
      <textarea id="commentInput" placeholder="${me ? '说点什么…（支持 @某人）' : '登录后才能评论'}"></textarea>
      <button class="btn primary" onclick="doComment(${number})">发表评论</button>
    </div>
    ${roots.length ? roots.map((c) => renderCommentNode(c, number, admin)).join('') : '<div class="empty">还没有评论</div>'}`;
}
function showReply(number, nodeId, nickname) {
  if (!requireLogin()) return;
  document.querySelectorAll('.reply-slot').forEach((s) => { s.innerHTML = ''; });
  const slot = document.getElementById('reply-' + nodeId);
  if (!slot) return;
  slot.innerHTML = `<div class="reply-box">
    <textarea id="replyInput" placeholder="回复 @${nickname}…"></textarea>
    <button class="btn primary" onclick="doReply('${number}', '${js(nodeId)}')">发送回复</button>
    <button class="btn" onclick="this.closest('.reply-slot').innerHTML=''">取消</button>
  </div>`;
  slot.querySelector('textarea').focus();
}

// 提交锁包装：所有写操作统一走这里
async function submitOnce(key, fn) {
  if (!lock(key)) return;
  try { await fn(); } finally { unlock(key); }
}
// 乐观插入评论 DOM：避免 KV 收敛延迟导致"发了看不到"而重复点击
function appendCommentDom(body, replyTo) {
  const box = document.querySelector('.comment-box');
  if (!box) return;
  const who = me?.nickname || '我';
  const html = `<div class="comment-card"><div class="post-meta">
    ${avatar(me, 34)}<div><b>${esc(who)}${badges(me)}</b><span>刚刚${replyTo ? ' · 回复' : ''}</span></div>
  </div><div class="comment-body">${renderBody(body)}</div></div>`;
  if (replyTo) {
    const parent = document.getElementById('reply-' + replyTo)?.closest('.comment-card');
    if (parent) { parent.insertAdjacentHTML('afterend', html); document.querySelectorAll('.reply-slot').forEach((s) => s.innerHTML = ''); }
    else box.insertAdjacentHTML('beforebegin', html);
  } else box.insertAdjacentHTML('beforebegin', html);
}
async function doReply(number, replyTo) {
  if (!requireLogin()) return;
  const body = $('#replyInput')?.value.trim();
  if (!body) return alert('回复内容不能为空');
  await submitOnce('comment:' + number, async () => {
    try { await api('/api/comments', { method: 'POST', body: JSON.stringify({ number, body, replyTo }) }); appendCommentDom(body, replyTo); }
    catch (e) { alert(e.message); }
  });
}
async function doComment(number) {
  if (!requireLogin()) return;
  const body = $('#commentInput').value.trim();
  if (!body) return alert('评论内容不能为空');
  await submitOnce('comment:' + number, async () => {
    try { await api('/api/comments', { method: 'POST', body: JSON.stringify({ number, body }) }); $('#commentInput').value = ''; appendCommentDom(body, null); }
    catch (e) { alert(e.message); }
  });
}
async function doRemove(type, id) {
  if (!confirm('确定删除吗？此操作不可恢复。')) return;
  await submitOnce('remove:' + id, async () => {
    try { await api('/api/remove', { method: 'POST', body: JSON.stringify({ targetType: type, targetId: id }) });
      if (type === 'discussion') go('home'); else renderDetail(state.detail);
    } catch (e) { alert(e.message); }
  });
}
let pendingLike = null;
async function doLike(type, id, btn) {
  if (!me) { pendingLike = { type, id }; showAuth(); return; }
  const key = 'like:' + type + ':' + id;
  if (!lock(key)) return;
  try {
    const r = await api('/api/like', { method: 'POST', body: JSON.stringify({ targetType: type, targetId: id }) });
    btn.classList.toggle('on', r.liked);
    btn.textContent = `${r.liked ? '♥' : '♡'} ${r.count}`;
  } catch (e) { alert(e.message); } finally { unlock(key); }
}
async function doFollow(userId, btn) {
  if (!requireLogin()) return;
  const key = 'follow:' + userId;
  if (!lock(key)) return;
  try { const r = await api('/api/follow', { method: 'POST', body: JSON.stringify({ userId }) }); btn.textContent = r.following ? '已关注' : '+ 关注'; }
  catch (e) { alert(e.message); } finally { unlock(key); }
}
async function doPin(type, id, pinned) {
  if (!requireLogin()) return;
  if (!lock('pin:' + id)) return;
  const next = !pinned;
  try {
    await api('/api/pin', { method: 'POST', body: JSON.stringify({ targetType: type, targetId: id, pinned: next }) });
    // 乐观更新：立即改按钮，避免 KV 收敛延迟导致"点了没反应"
    const btn = document.querySelector(`button[onclick^="doPin('${type}', '${js(id)}'"]`);
    if (btn) btn.textContent = next ? '取消置顶' : '置顶';
  } catch (e) { alert(e.message); } finally { unlock('pin:' + id); }
}

// ---------- 用户主页 ----------
async function openUser(id) { state.userPage = id; state.detail = null; state.tab = 'profile'; render(); }
async function renderUserPage(id) {
  const [{ user, stats }, relRes, { posts: allPosts }, presRes] = await Promise.all([
    api('/api/users/' + encodeURIComponent(id)),
    me ? api('/api/relation?id=' + encodeURIComponent(id)) : Promise.resolve(null),
    api('/api/posts'),
    me ? api('/api/presence?id=' + encodeURIComponent(id)) : Promise.resolve(null),
  ]);
  const hisPosts = allPosts.filter((p) => p.author?.id === id);
  const isMe = me && me.id === id;
  const rel = relRes || { iFollow: false, followsMe: false, mutual: false, amAdmin: isAdmin };
  const canDm = isAdmin || rel.mutual;
  $('#main').innerHTML = `
    <button class="back" onclick="go('home')">← 返回首页</button>
    <div class="card">
      <div class="profile-head">
        ${avatar(user, 64, false)}
        <div><h2>${esc(user.nickname)}${badges(user)}</h2>
          <div class="profile-stats"><span>${user.regNo ? 'NO.' + user.regNo : ''}</span><span>@${esc(user.id)}</span><span>${stats.posts} 帖</span><span>${stats.comments} 评论</span><span>${stats.followers} 粉丝</span></div>
          ${presRes ? `<div class="presence-line">${presenceText(presRes)}</div>` : ''}
          ${user.bio ? `<div class="user-bio">${esc(user.bio)}</div>` : ''}
        </div>
        <div class="profile-actions">
          ${!isMe && me ? `<button class="btn" onclick="doFollow('${js(user.id)}', this)">${rel.iFollow ? '已关注' : '+ 关注'}</button>` : ''}
          ${!isMe && me ? (canDm
            ? `<button class="btn" onclick="dmPerson('${js(user.id)}','${js(user.nickname)}')">私信</button>`
            : `<button class="btn" onclick="alert('私信需要双方互相关注后才能使用，先互相关注吧')">🔒 私信</button>`) : ''}
          ${isAdmin && !isMe ? `<button class="btn" onclick="adminMsgTo('${js(user.id)}','${js(user.nickname)}')">发消息</button>` : ''}
          ${isMe ? '<button class="btn" onclick="showEditBio()">编辑资料</button>' : ''}
        </div>
      </div>
    </div>
    <h3 class="sec-title">TA 发的帖</h3>
    ${hisPosts.length ? hisPosts.map((p) => postCard(p, 36)).join('') : '<div class="empty">还没发过帖</div>'}`;
}

// 管理员从用户主页直接发消息
function adminMsgTo(userId, nickname) {
  $('#modalRoot').innerHTML = `
    <div class="modal-mask" onclick="if(event.target===this)closeAuth()"><div class="modal">
      <h2>发消息给 ${esc(nickname)}</h2>
      <div class="field"><label>消息内容</label><textarea id="admDirectMsg" placeholder="输入消息…"></textarea></div>
      <div id="admDirectRet" class="hint"></div>
      <button class="btn primary" onclick="sendAdminDirect('${js(userId)}')">发送</button>
      <button class="btn" style="margin-top:8px" onclick="closeAuth()">关闭</button>
    </div></div>`;
}
async function sendAdminDirect(userId) {
  const ret = $('#admDirectRet');
  const content = $('#admDirectMsg').value.trim();
  if (!content) return (ret.textContent = '消息内容不能为空');
  if (!lock('adminDirect')) return;
  try {
    await api('/api/admin/message', { method: 'POST', body: JSON.stringify({ userId, content }) });
    ret.style.color = 'var(--primary)'; ret.textContent = '已发送';
    $('#admDirectMsg').value = '';
  } catch (e) { ret.textContent = e.message; } finally { unlock('adminDirect'); }
}

// ---------- 私信 ----------
let dmCurrent = null;
let groupCurrent = null;
async function renderDm() {
  if (!me) return needLogin();
  // 群聊界面
  if (groupCurrent) return renderGroupChat(groupCurrent);
  const [{ conversations, unread }, { groups }] = await Promise.all([
    api('/api/dm/conversations'), api('/api/group/list'),
  ]);
  renderHeader();
  const badge = $('#dmBadge');
  if (badge) { badge.textContent = unread > 99 ? '99+' : unread; badge.hidden = unread === 0; }
  if (!dmCurrent) {
    $('#main').innerHTML = `
      <div class="page-head"><h1>私信</h1><button class="btn" onclick="showCreateGroup()">＋ 建群</button></div>
      ${groups.length ? `<h3 class="sec-title">群聊（${groups.length}）</h3>
        ${groups.map((g) => `<div class="card conv-item" onclick="openGroup('${js(g.id)}','${js(g.name)}')">
          <span class="group-avatar">👥</span><div class="conv-txt"><b>${esc(g.name)}</b><span>${g.last ? esc(excerpt(g.last.content, 40)) : '暂无消息'}</span></div>
          <span class="time">${g.last ? fmtTime(g.last.created_at) : ''}</span>
        </div>`).join('')}` : ''}
      <h3 class="sec-title">好友私信</h3>
      ${conversations.length ? conversations.map((c) => `<div class="card conv-item" onclick="openDm('${js(c.id)}','${js(c.user?.nickname||c.id)}')">
        ${avatar(c.user, 44)}<div class="conv-txt"><b>${esc(c.user?.nickname || c.id)}</b><span>${esc(excerpt(c.last.content, 40))}</span></div>
        <span class="time">${fmtTime(c.last.created_at)}</span>
      </div>`).join('') : '<div class="empty">还没有私信。可以在漂流瓶里给对方发私信，或让管理员给你发消息。</div>'}`;
    return;
  }
  // 单人聊天窗口
  const { messages } = await api('/api/dm/list?user=' + encodeURIComponent(dmCurrent.id));
  $('#main').innerHTML = `
    <button class="back" onclick="dmCurrent=null;renderDm()">← 返回私信列表</button>
    <div class="page-head"><h1>与 ${esc(dmCurrent.nickname)} 的私信</h1></div>
    <div class="chat-box">
      ${messages.length ? messages.map((m) => `<div class="chat-msg ${m.from === me.id ? 'mine' : ''}">
        <div class="chat-bubble">${esc(m.content)}</div><div class="chat-time">${fmtTime(m.created_at)}</div>
      </div>`).join('') : '<div class="empty">还没有消息，发第一条吧</div>'}
    </div>
    <div class="chat-compose">
      <input type="text" id="dmInput" maxlength="500" placeholder="输入私信…" onkeydown="if(event.key==='Enter')sendDm()">
      <button class="btn primary" onclick="sendDm()">发送</button>
    </div>`;
  const box = $('.chat-box'); if (box) box.scrollTop = box.scrollHeight;
}

// ---------- 群聊 ----------
function openGroup(id, name) { groupCurrent = { id, name }; dmCurrent = null; state.tab = 'dm'; state.userPage = null; state.detail = null; renderDm(); }
function openGroupById(id) { openGroup(id, '群聊'); }
async function renderGroupChat(g) {
  const [{ messages }, { group }] = await Promise.all([
    api('/api/group/messages?id=' + encodeURIComponent(g.id)),
    api('/api/group/detail?id=' + encodeURIComponent(g.id)),
  ]);
  const members = group.members || [];
  $('#main').innerHTML = `
    <button class="back" onclick="groupCurrent=null;renderDm()">← 返回私信列表</button>
    <div class="page-head"><h1>${esc(group.name)}</h1><span class="hint">${members.length} 人</span></div>
    <div class="group-members">${members.map((m) => `<span class="group-member" onclick="openUser('${js(m.id)}')">${esc(m.nickname)}</span>`).join('')}</div>
    <div class="chat-box">
      ${messages.length ? messages.map((m) => `<div class="chat-msg ${m.from === me.id ? 'mine' : ''}">
        <div class="chat-author">${esc(m.user?.nickname || m.from)}</div>
        <div class="chat-bubble">${esc(m.content)}</div><div class="chat-time">${fmtTime(m.created_at)}</div>
      </div>`).join('') : '<div class="empty">还没有消息，说第一句吧</div>'}
    </div>
    <div class="chat-compose">
      <input type="text" id="groupInput" maxlength="500" placeholder="输入消息…" onkeydown="if(event.key==='Enter')sendGroupMsg()">
      <button class="btn primary" onclick="sendGroupMsg()">发送</button>
    </div>`;
  const box = $('.chat-box'); if (box) box.scrollTop = box.scrollHeight;
}
async function sendGroupMsg() {
  if (!groupCurrent) return;
  const input = $('#groupInput');
  const content = input.value.trim();
  if (!content) return;
  if (!lock('groupsend')) return;
  try {
    await api('/api/group/send', { method: 'POST', body: JSON.stringify({ id: groupCurrent.id, content }) });
    input.value = '';
    await renderGroupChat(groupCurrent);
    const box = $('.chat-box'); if (box) box.scrollTop = box.scrollHeight;
  } catch (e) { alert(e.message); } finally { unlock('groupsend'); }
}
async function showCreateGroup() {
  const { users } = await api('/api/users');
  const others = users.filter((u) => u.id !== me.id);
  $('#modalRoot').innerHTML = `
    <div class="modal-mask" onclick="if(event.target===this)closeAuth()"><div class="modal wide">
      <h2>建群</h2>
      <div class="field"><label>群名称（可选，默认"新群聊"）</label><input type="text" id="groupName" maxlength="30" placeholder="输入群名…"></div>
      <div class="field"><label>选择好友（至少 1 人）</label>
        <div class="group-pick-list">
          ${others.map((u) => `<label class="group-pick"><input type="checkbox" value="${esc(u.id)}"> ${avatar(u, 28, false)} ${esc(u.nickname)} (@${esc(u.id)})</label>`).join('') || '<div class="hint">还没有其他用户</div>'}
        </div>
      </div>
      <div id="groupRet" class="hint"></div>
      <button class="btn primary" onclick="createGroup()">建群</button>
      <button class="btn" style="margin-top:8px" onclick="closeAuth()">取消</button>
    </div></div>`;
}
async function createGroup() {
  const ret = $('#groupRet');
  const members = [...document.querySelectorAll('.group-pick input:checked')].map((i) => i.value);
  if (!members.length) return (ret.textContent = '请至少选择一位好友');
  const name = $('#groupName').value.trim() || '新群聊';
  if (!lock('groupcreate')) return;
  try {
    const r = await api('/api/group/create', { method: 'POST', body: JSON.stringify({ name, members }) });
    closeAuth();
    groupCurrent = { id: r.id, name }; dmCurrent = null;
    state.tab = 'dm'; state.userPage = null; state.detail = null;
    await render();
  } catch (e) { ret.textContent = e.message; } finally { unlock('groupcreate'); }
}
function openDm(id, nickname) { dmCurrent = { id, nickname }; renderDm(); }
async function sendDm() {
  if (!dmCurrent) return;
  const input = $('#dmInput');
  const content = input.value.trim();
  if (!content) return;
  if (!lock('dmsend')) return;
  try {
    await api('/api/dm/send', { method: 'POST', body: JSON.stringify({ to: dmCurrent.id, content }) });
    input.value = '';
    await renderDm();
    const box = $('.chat-box'); if (box) box.scrollTop = box.scrollHeight;
  } catch (e) { alert(e.message); } finally { unlock('dmsend'); }
}

// ---------- 漂流瓶 ----------
async function renderBottle() {
  if (!me) return needLogin();
  const [{ bottles: mine }, { bottles: inbox }] = await Promise.all([api('/api/bottle/mine'), api('/api/bottle/inbox')]);
  $('#main').innerHTML = `
    <div class="page-head"><h1>漂流瓶</h1></div>
    <div class="card bottle-card">
      <h3>扔一个漂流瓶</h3>
      <p class="hint">写下的内容会在 2 天到 1 周后，随机漂到某个同学手里。对方登录后会自动收到并看到是你扔的。</p>
      <div class="field"><textarea id="bottleInput" maxlength="100" placeholder="写点什么…（最多 100 字）"></textarea>
        <div class="hint" style="text-align:right"><span id="bottleCount">0</span>/100</div></div>
      <button class="btn primary" onclick="throwBottle()">扔出去</button>
    </div>
    ${inbox.length ? `<div class="card bottle-card">
      <h3>漂到我这的（${inbox.length}）</h3>
      ${inbox.map((b) => `<div class="bottle-inbox-item" onclick="showBottlePopup(${JSON.stringify(b).replace(/</g,'&lt;')})">
        <span class="bottle-emoji">🏺</span><span>一封漂流瓶 · 来自 @${esc(b.sender?.nickname || b.sender?.id || '匿名')}</span>
      </div>`).join('')}
    </div>` : ''}
    <h3 class="sec-title">我扔过的（${mine.length}）</h3>
    ${mine.length ? mine.map((b) => `<div class="card bottle-mine">
      <div>${esc(b.content)}</div>
      <div class="hint">${fmtTime(b.created_at)} · ${b.delivered ? (b.seen ? '已被查看' : '已漂出，等待被捞到') : '还在漂流中…'}</div>
    </div>`).join('') : '<div class="empty">你还没扔过漂流瓶</div>'}`;
  const ta = $('#bottleInput'); if (ta) ta.addEventListener('input', () => { $('#bottleCount').textContent = ta.value.length; });
}
// 黄色褶皱纸弹出漂流瓶
function showBottlePopup(b) {
  const sender = b.sender || {};
  const canDm = sender.id && sender.id !== me.id;
  $('#modalRoot').innerHTML = `
    <div class="modal-mask bottle-mask" onclick="if(event.target===this)closeBottlePopup('${js(b.id)}')">
      <div class="paper-bottle">
        <div class="paper-fold"></div>
        <div class="paper-title">🏺 一封漂流瓶</div>
        <div class="paper-content">${esc(b.content)}</div>
        <div class="paper-from">—— 来自 @${esc(sender.nickname || sender.id || '匿名')}</div>
        <div class="paper-actions">
          ${canDm ? `<button class="btn primary" onclick="dmFromBottleAndClose('${js(b.id)}','${js(sender.id)}','${js(sender.nickname)}')">私信 TA</button>` : ''}
          <button class="btn" onclick="closeBottlePopup('${js(b.id)}')">收好了</button>
        </div>
      </div>
    </div>`;
}
async function closeBottlePopup(id) {
  $('#modalRoot').innerHTML = '';
  if (id) { try { await api('/api/bottle/seen', { method: 'POST', body: JSON.stringify({ id }) }); } catch (e) {} }
}
async function dmFromBottleAndClose(id, uid, nickname) {
  await closeBottlePopup(id);
  dmFromBottle(uid, nickname);
}
// 登录后检查收件箱，有漂流瓶就弹出
async function checkBottleInbox() {
  if (!me) return;
  try {
    const { bottles } = await api('/api/bottle/inbox');
    if (bottles.length) showBottlePopup(bottles[0]); // 一次弹一个，关闭后可再点开
  } catch (e) { /* 忽略 */ }
}
async function throwBottle() {
  const input = $('#bottleInput');
  const content = input.value.trim();
  if (!content) return alert('写点内容再扔');
  if (!lock('bottleThrow')) return;
  try {
    await api('/api/bottle/throw', { method: 'POST', body: JSON.stringify({ content }) });
    input.value = ''; $('#bottleCount').textContent = '0';
    alert('漂流瓶已扔出，2 天到 1 周内会漂到某个人手里');
    renderBottle();
  } catch (e) { alert(e.message); } finally { unlock('bottleThrow'); }
}
function dmFromBottle(id, nickname) { dmCurrent = { id, nickname }; state.tab = 'dm'; state.userPage = null; state.detail = null; render(); }
function dmPerson(id, nickname) { dmCurrent = { id, nickname }; state.tab = 'dm'; state.userPage = null; state.detail = null; render(); }

// ---------- 搜索 ----------
async function renderSearch() {
  const q = state.searchQuery;
  $('#main').innerHTML = `
    <div class="page-head"><h1>搜索</h1></div>
    <div class="card"><div class="search-row">
      <input type="text" id="searchInput" placeholder="搜索帖子标题/正文，或账号 ID/昵称" value="${esc(q)}" onkeydown="if(event.key==='Enter')doSearch()">
      <button class="btn primary" onclick="doSearch()">搜索</button>
    </div></div>
    ${q ? `<div class="tabs">
      <button class="${state.searchTab === 'posts' ? 'active' : ''}" onclick="switchSearch('posts')">帖子</button>
      <button class="${state.searchTab === 'users' ? 'active' : ''}" onclick="switchSearch('users')">账号</button>
    </div><div id="searchResults"><div class="loading">搜索中…</div></div>` : '<div class="empty">输入关键词开始搜索</div>'}`;
  if (q) loadSearchResults();
}
function doSearch() { state.searchQuery = $('#searchInput').value.trim(); renderSearch(); }
function switchSearch(tab) { state.searchTab = tab; renderSearch(); }
async function loadSearchResults() {
  const box = $('#searchResults');
  if (!box) return;
  try {
    const { posts, users } = await api('/api/search?q=' + encodeURIComponent(state.searchQuery));
    if (state.searchTab === 'posts') {
      box.innerHTML = posts.length ? posts.map((p) => postCard(p, 36)).join('') : '<div class="empty">没有找到相关帖子</div>';
    } else {
      box.innerHTML = users.length ? users.map((u) => `<div class="card post-meta">
        ${avatar(u, 40)}<div><b>${esc(u.nickname)}${badges(u)}</b><span>@${esc(u.id)}</span></div>
        ${me && me.id !== u.id ? `<button class="btn" style="margin-left:auto" onclick="doFollow('${js(u.id)}', this)">+ 关注</button>` : ''}
      </div>`).join('') : '<div class="empty">没有找到相关账号</div>';
    }
  } catch (e) { box.innerHTML = `<div class="empty">${esc(e.message)}</div>`; }
}

// ---------- 发帖 ----------
function renderCompose() {
  $('#main').innerHTML = `
    <div class="page-head"><h1>发新帖</h1></div>
    <div class="card compose">
      <input id="titleInput" class="title-input" type="text" maxlength="200" placeholder="标题（会用大字号显示）">
      <textarea id="bodyInput" class="body-input" placeholder="正文…（支持 @某人；图片会插入到正文末尾）"></textarea>
      <div class="compose-tools">
        <label class="file-btn">上传图片<input type="file" id="imgInput" accept="image/*" hidden onchange="uploadImage(this)"></label>
        <span id="uploadStatus" class="hint">不审核，直接发布</span>
      </div>
      <button class="btn primary" onclick="submitPost()">发布</button>
    </div>`;
}
async function uploadImage(input) {
  if (!requireLogin()) { input.value = ''; return; }
  const file = input.files[0];
  if (!file) return;
  const status = $('#uploadStatus');
  status.textContent = '上传中…';
  if (!lock('upload')) { input.value = ''; return; }
  try {
    const form = new FormData(); form.append('file', file);
    const r = await api('/api/upload', { method: 'POST', body: form });
    const body = $('#bodyInput');
    body.value += (body.value ? '\n\n' : '') + `![${file.name}](${API}${r.url})`;
    status.textContent = '图片已插入正文';
  } catch (e) { status.textContent = '上传失败：' + e.message; }
  finally { unlock('upload'); input.value = ''; }
}
async function submitPost() {
  if (!requireLogin()) return;
  const title = $('#titleInput').value.trim(), body = $('#bodyInput').value.trim();
  if (!title || !body) return alert('标题和正文都要填');
  await submitOnce('post', async () => {
    try { const r = await api('/api/posts', { method: 'POST', body: JSON.stringify({ title, body }) }); openPost(r.number); }
    catch (e) { alert(e.message); }
  });
}

// ---------- 消息 / 通知 ----------
async function renderMessages() {
  if (!me) return needLogin();
  const { notifications } = await api('/api/notifications');
  if (unread) { await api('/api/notifications/read', { method: 'POST', body: '{}' }); unread = 0; renderHeader(); }
  const text = (n) => {
    const who = esc(n.actor?.nickname || '某人');
    if (n.type === 'like') return `${who} 赞了你的${n.target_type === 'comment' ? '评论' : '帖子'}`;
    if (n.type === 'comment') return `${who} 评论了你的帖子`;
    if (n.type === 'reply') return `${who} 回复了你的评论`;
    if (n.type === 'follow') return `${who} 关注了你`;
    if (n.type === 'mention') return `<b>@提及</b> ${who} 在${n.target_type === 'group' ? '群聊' : '帖子'}里 @ 了你：${esc(excerpt(n.extra, 40))}`;
    if (n.type === 'adminmsg') return `<b>管理员消息</b> ${who}：${esc(n.extra)}`;
    if (n.type === 'gold') return `<b>金标申请</b> ${who} 申请认证「${esc(n.extra)}」${isAdmin ? ` <button class="btn mini" onclick="approveFromNotif('${js(n.actor_id)}','${esc(n.extra)}')">审核</button>` : ''}`;
    if (n.type === 'goldok') return `你的金标认证已通过：「${esc(n.extra)}」`;
    return `${who} 有新动态`;
  };
  $('#main').innerHTML = `
    <div class="page-head"><h1>消息</h1>
      <div style="display:flex;gap:8px">
        ${me && !me.gold ? '<button class="btn" onclick="showGoldApply()">申请金标认证</button>' : ''}
        ${isAdmin ? `<button class="btn" onclick="showAdminTools()">管理员工具</button>` : ''}
      </div></div>
    <div class="notice-bar">💬 想获得金标认证？在下方或"消息"页点「申请金标认证」，按内置模板填写后@管理员，审核通过即可。详见顶部「说明」。</div>
    ${notifications.length ? notifications.map((n) => `
      <div class="card notif-item ${n.is_read ? '' : 'unread'}" ${n.target_type === 'discussion' ? `onclick="openPost('${esc(n.target_id)}')" style="cursor:pointer"` : n.target_type === 'group' ? `onclick="openGroupById('${esc(n.target_id)}')" style="cursor:pointer"` : ''}>
        ${avatar(n.actor, 40)}
        <div class="txt">${text(n)}<div class="time">${fmtTime(n.created_at)}</div></div>
      </div>`).join('') : '<div class="empty">还没有消息</div>'}`;
}
function approveFromNotif() { go('messages'); setTimeout(showAdminTools, 100); }

// ---------- 使用说明 + 金标模板 ----------
const GOLD_TEMPLATE = (id, nickname) =>
  `@管理员，我要申请金标认证。\n我的 ID：${id}\n我的名称：${nickname}\n金标内容：（在这里写你想展示的头衔，例如：万维局浏览器作者）\n\n说明：提交后管理员会在消息里收到申请，审核通过后你的名字旁会显示金色 V 标志和金标内容。一旦认证通过，金标内容不可再修改，请确认后再提交。`;

function renderHelp() {
  const tpl = GOLD_TEMPLATE(me?.id || '你的ID', me?.nickname || '你的名称');
  $('#main').innerHTML = `
    <div class="page-head"><h1>使用说明</h1></div>
    <div class="card help-card">
      <h3>班级论坛使用说明</h3>
      <p>这是一个可以自由交流的小论坛，欢迎任何人加入。<b>所有内容都存在自己的服务器里，不会放到 GitHub 公开区。</b></p>
      <ul class="help-list">
        <li><b>发帖 / 评论</b>：顶部「发帖」发新帖；帖子详情里可评论、可点「回复」进行楼中楼对话，正文里输入 <span class="at">@昵称</span> 可以提醒对方。发帖直接发布，无需等待审核。</li>
        <li><b>头像</b>：「我的 → 编辑资料」里更换头像；点别人的头像可进入 TA 的主页。</li>
        <li><b>点赞 / 关注 / 置顶</b>：爱心点赞、关注发帖人；管理员可置顶帖子和评论。</li>
        <li><b>消息</b>：有人赞你、评论你、回复你、@你、关注你，或管理员发消息给你，都会显示在「消息」里。</li>
        <li><b>管理员</b>：名字旁有醒目的浅蓝「管理员」标识，拥有最高权限，负责日常审核——可用「管理员工具」删除不合规的帖子、评论和图片，给任意用户发消息，审核金标申请，以及对违规用户禁言或封号。</li>
      </ul>
    </div>
    <div class="card help-card">
      <h3>✦ 金标认证说明</h3>
      <p>金标认证会在你的名字旁显示一个<b>金色 V</b> 和你自定义的头衔文字（例如「万维局浏览器作者」）。只有管理员能审核通过。</p>
      <p class="warn">⚠️ 一旦认证通过，金标内容将无法修改，请确认后再提交。</p>
      <h4>申请模板（点「复制模板」或「一键填入」）</h4>
      <pre class="tpl-box" id="tplBox">${esc(tpl)}</pre>
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px">
        <button class="btn" onclick="copyTemplate()">复制模板</button>
        <button class="btn primary" onclick="fillTemplate()">一键填入并申请</button>
      </div>
    </div>`;
}
function copyTemplate() {
  const text = GOLD_TEMPLATE(me?.id || '', me?.nickname || '');
  navigator.clipboard?.writeText(text).then(() => alert('模板已复制')).catch(() => alert('复制失败，请长按选择文字'));
}
function fillTemplate() {
  if (!requireLogin()) return;
  if (me.gold) return alert('你已认证，金标内容不可修改');
  showGoldApply();
  setTimeout(() => { const inp = $('#goldText'); if (inp) inp.focus(); }, 50);
}

// ---------- 管理员工具（消息 / 金标 / 内容审核 / 用户管理）----------
let adminTab = 'msg';
let adminCache = null;
async function showAdminTools(tab) {
  if (!isAdmin) return;
  if (tab) adminTab = tab;
  if (!adminCache) {
    const [u, r, im, po] = await Promise.all([
      api('/api/users'), api('/api/gold/requests'), api('/api/admin/images'), api('/api/admin/posts'),
    ]);
    adminCache = { users: u.users, requests: r.requests, images: im.images, posts: po.posts };
  }
  const { users, requests, images, posts } = adminCache;
  const tabs = [['msg','发消息'],['gold','金标审核'],['content','内容审核'],['users','用户管理'],['presence','在线状态'],['dm','私信记录'],['bottle','漂流瓶记录']];
  let body = '';
  if (adminTab === 'msg') {
    body = `<h3>向用户发消息</h3>
      <div class="field"><label>选择用户</label><select id="admUser">${users.map((u) => `<option value="${esc(u.id)}">${esc(u.nickname)} (@${esc(u.id)})</option>`).join('')}</select></div>
      <div class="field"><label>消息内容</label><textarea id="admMsg" placeholder="输入要发送的消息…"></textarea></div>
      <button class="btn primary" onclick="sendAdminMsg()">发送</button>`;
  } else if (adminTab === 'gold') {
    body = `<h3>金标认证申请</h3>
      ${requests.length ? requests.map((r) => `<div class="gold-req">
        <b>${esc(r.user?.nickname || r.user_id)}</b> 申请「${esc(r.text)}」 <span class="hint">${r.status === 'approved' ? '已通过' : '待审核'}</span>
        ${r.status !== 'approved' ? `<button class="btn mini" onclick="approveGold('${js(r.id)}')">通过</button>` : ''}
      </div>`).join('') : '<div class="hint">暂无申请</div>'}`;
  } else if (adminTab === 'content') {
    body = `<h3>内容审核（发现不合规立即删除）</h3>
      <div class="audit-sub">帖子（${posts.length}）</div>
      ${posts.length ? posts.map((p) => `<div class="audit-row">
        <span>#${p.number} ${esc(p.title)} <small>by ${esc(p.author?.nickname || '?')} · ${fmtTime(p.createdAt)}</small></span>
        <button class="btn mini danger" onclick="adminRemove('discussion','${p.number}')">删除</button>
      </div>`).join('') : '<div class="hint">暂无帖子</div>'}
      <div class="audit-sub">图片（${images.length}）</div>
      ${images.length ? images.map((im) => `<div class="audit-row">
        <img src="${API}${esc(im.id.startsWith('im') ? '/api/img/' + im.id : '')}" class="audit-thumb" alt="">
        <span>${esc(im.user?.nickname || '?')} · ${fmtTime(im.created_at)}</span>
        <button class="btn mini danger" onclick="adminRemoveImage('${js(im.id)}')">删除图片</button>
      </div>`).join('') : '<div class="hint">暂无图片</div>'}`;
  } else if (adminTab === 'users') {
    body = `<h3>完整用户列表（共 ${users.length} 人）</h3>
      <div class="field"><label>处罚时长（到期自动解除）</label>
        <select id="admDuration">
          <option value="60">1 分钟</option>
          <option value="300">5 分钟</option>
          <option value="3600">1 小时</option>
          <option value="86400">1 天</option>
          <option value="0">永久</option>
        </select></div>
      ${users.map((u) => `<div class="admin-user-card">
        <div class="auc-head">
          ${avatar(u, 40, false)}
          <div class="auc-name"><b>${esc(u.nickname)}</b>${u.isAdmin ? ' <span class="badge-admin">管理员</span>' : ''}${u.gold ? ` <span class="badge-gold">V ${esc(u.gold)}</span>` : ''}
            <div class="auc-sub">@${esc(u.id)} · ${u.regNo ? 'NO.' + u.regNo : ''} · 注册于 ${fmtTime(u.createdAt)}</div>
          </div>
        </div>
        ${u.bio ? `<div class="auc-bio">${esc(u.bio)}</div>` : ''}
        <div class="auc-status">
          ${u.banned ? `<b style="color:var(--danger)">已封${u.bannedUntil ? '·至' + fmtTime(new Date(u.bannedUntil).toISOString()) : ''}</b>` : '<span>正常</span>'}
          ${u.muted ? `<b style="color:#b45309">已禁言${u.mutedUntil ? '·至' + fmtTime(new Date(u.mutedUntil).toISOString()) : ''}</b>` : ''}
          ${!u.isAdmin ? `<span class="audit-btns">
            <button class="btn mini" onclick="adminMute('${js(u.id)}',${!u.muted})">${u.muted ? '解禁' : '禁言'}</button>
            <button class="btn mini danger" onclick="adminBan('${js(u.id)}',${!u.banned})">${u.banned ? '解封' : '封号'}</button>
          </span>` : ''}
        </div>
      </div>`).join('')}`;
  } else if (adminTab === 'dm') {
    body = '<div class="loading">加载私信记录…</div>';
  } else if (adminTab === 'bottle') {
    body = '<div class="loading">加载漂流瓶记录…</div>';
  } else if (adminTab === 'presence') {
    body = '<div class="loading">加载在线状态…</div>';
  }
  $('#modalRoot').innerHTML = `
    <div class="modal-mask" onclick="if(event.target===this)closeAuth()"><div class="modal wide">
      <h2>管理员工具</h2>
      <div class="tabs admin-tabs">${tabs.map(([k,label]) => `<button class="${adminTab===k?'active':''}" onclick="showAdminTools('${k}')">${label}</button>`).join('')}</div>
      <div class="admin-body">${body}</div>
      <div id="admRet" class="hint"></div>
      <button class="btn" style="margin-top:14px" onclick="closeAuth()">关闭</button>
    </div></div>`;
  // 私信记录 / 漂流瓶记录：异步加载完整数据
  if (adminTab === 'dm') {
    try {
      const { messages } = await api('/api/admin/dm/all');
      const box = $('.admin-body');
      if (box) box.innerHTML = `<h3>全部私信记录（管理员可见完整内容，共 ${messages.length} 条）</h3>
        ${messages.length ? messages.map((m) => `<div class="audit-row">
          <span><b>${esc(m.fromUser?.nickname || m.from)}</b> → @${esc(m.to)}：${esc(m.content)} <small>${fmtTime(m.created_at)}</small></span>
        </div>`).join('') : '<div class="hint">暂无私信</div>'}`;
    } catch (e) { const box = $('.admin-body'); if (box) box.innerHTML = `<div class="empty">${esc(e.message)}</div>`; }
  } else if (adminTab === 'bottle') {
    try {
      const { bottles } = await api('/api/admin/bottles');
      const box = $('.admin-body');
      if (box) box.innerHTML = `<h3>全部漂流瓶（共 ${bottles.length} 个）</h3>
        ${bottles.length ? bottles.map((b) => `<div class="audit-row">
          <span>${esc(b.content)} <small>来自 ${esc(b.sender?.nickname || b.user_id)} · ${fmtTime(b.created_at)} · ${b.viewer_id ? '已被捞' : '漂流中'}</small></span>
        </div>`).join('') : '<div class="hint">暂无漂流瓶</div>'}`;
    } catch (e) { const box = $('.admin-body'); if (box) box.innerHTML = `<div class="empty">${esc(e.message)}</div>`; }
  } else if (adminTab === 'presence') {
    try {
      const { users, peak, online } = await api('/api/admin/presence');
      const box = $('.admin-body');
      const now = Date.now();
      const peakBar = peak
        ? `<div class="notice-bar" style="background:#fef3c7;border-color:#fcd34d;color:#92400e">⚡ 高峰期（在线 ${online} 人）：已启用限流 — 私信20/评论5/发帖2/群消息10（群主12）每天，管理员不受限</div>`
        : `<div class="notice-bar" style="background:#ecfdf5;border-color:#a7f3d0;color:#065f46">✓ 平时（在线 ${online} 人）：不限制，正常使用。达到30人自动进入高峰期，低于20人恢复。</div>`;
      if (box) box.innerHTML = peakBar + `<h3>全员在线状态（管理员可见）</h3>
        ${users.length ? users.map((u) => {
          const online = u.online;
          const txt = online
            ? `● 在线 · 已上线 ${fmtDuration(now - u.sessionStart)}`
            : `○ 离线 · 已下线 ${fmtDuration(u.lastSeen ? now - u.lastSeen : 0)}`;
          const detail = u.sessionStart && u.lastSeen ? `本次在线 ${fmtDuration(u.lastSeen - u.sessionStart)}` : '';
          return `<div class="audit-row"><span><b>${esc(u.nickname)}</b> (@${esc(u.id)}) <span class="presence ${online ? 'online' : 'offline'}">${txt}</span> <small>${detail}</small></span></div>`;
        }).join('') : '<div class="hint">暂无用户</div>'}`;
    } catch (e) { const box = $('.admin-body'); if (box) box.innerHTML = `<div class="empty">${esc(e.message)}</div>`; }
  }
}
function adminRefresh() { adminCache = null; showAdminTools(adminTab); }
async function sendAdminMsg() {
  const ret = $('#admRet');
  if (!lock('admmsg')) return;
  try {
    await api('/api/admin/message', { method: 'POST', body: JSON.stringify({ userId: $('#admUser').value, content: $('#admMsg').value }) });
    ret.style.color = 'var(--primary)'; ret.textContent = '已发送';
    $('#admMsg').value = '';
  } catch (e) { ret.textContent = e.message; } finally { unlock('admmsg'); }
}
async function approveGold(rid) {
  if (!lock('gold:' + rid)) return;
  try { await api('/api/gold/approve', { method: 'POST', body: JSON.stringify({ requestId: rid }) }); adminRefresh(); }
  catch (e) { $('#admRet').textContent = e.message; } finally { unlock('gold:' + rid); }
}
async function adminRemove(type, id) {
  if (!confirm('确定删除？此操作不可恢复。')) return;
  if (!lock('admremove:' + id)) return;
  try { await api('/api/remove', { method: 'POST', body: JSON.stringify({ targetType: type, targetId: id }) }); adminRefresh(); }
  catch (e) { $('#admRet').textContent = e.message; } finally { unlock('admremove:' + id); }
}
async function adminRemoveImage(id) {
  if (!confirm('确定删除这张图片？')) return;
  if (!lock('admi:' + id)) return;
  try { await api('/api/admin/delete-image', { method: 'POST', body: JSON.stringify({ id }) }); adminRefresh(); }
  catch (e) { $('#admRet').textContent = e.message; } finally { unlock('admi:' + id); }
}
function selectedDuration() { return Number($('#admDuration')?.value || 0); }
async function adminMute(userId, muted) {
  if (!lock('admmute:' + userId)) return;
  const durationSec = muted ? selectedDuration() : 0;
  try {
    const r = await api('/api/admin/mute', { method: 'POST', body: JSON.stringify({ userId, muted, durationSec }) });
    adminRefresh();
    if (r.until) { const ret = $('#admRet'); if (ret) { ret.style.color='var(--primary)'; ret.textContent = '已禁言，' + fmtTime(new Date(r.until).toISOString()) + ' 自动解除'; } }
  } catch (e) { $('#admRet').textContent = e.message; } finally { unlock('admmute:' + userId); }
}
async function adminBan(userId, banned) {
  if (!confirm(banned ? '确定封号？该用户将无法登录。' : '确定解封？')) return;
  if (!lock('admbn:' + userId)) return;
  const durationSec = banned ? selectedDuration() : 0;
  try {
    const r = await api('/api/admin/ban', { method: 'POST', body: JSON.stringify({ userId, banned, durationSec }) });
    adminRefresh();
    if (r.until) { const ret = $('#admRet'); if (ret) { ret.style.color='var(--primary)'; ret.textContent = '已封号，' + fmtTime(new Date(r.until).toISOString()) + ' 自动解封'; } }
  } catch (e) { $('#admRet').textContent = e.message; } finally { unlock('admbn:' + userId); }
}

// ---------- 我的 ----------
async function renderProfile() {
  if (!me) return needLogin();
  const [postsRes, commentsRes, followingRes, followersRes] = await Promise.all([
    api('/api/my/posts'), api('/api/my/comments'), api('/api/following'), api('/api/followers'),
  ]);
  const posts = postsRes.posts, comments = commentsRes.comments, following = followingRes.users, followers = followersRes.users;
  let content = '';
  if (state.profileTab === 'posts') {
    content = posts.length ? posts.map((p) => `<div class="card post-card" onclick="openPost(${p.discussion_number})">
      <h2 class="post-title" style="font-size:18px">${esc(p.title)}</h2>
      <p class="post-excerpt">${esc(excerpt(p.body))}</p>
      <div class="post-foot"><span>${fmtTime(p.created_at)}</span></div></div>`).join('') : '<div class="empty">你还没发过帖子</div>';
  } else if (state.profileTab === 'comments') {
    content = comments.length ? comments.map((c) => `<div class="card">
      <div class="post-foot">评论于帖子 #${c.discussion_number} · ${fmtTime(c.created_at)}</div>
      <div class="comment-body">${esc(excerpt(c.body, 200))}</div></div>`).join('') : '<div class="empty">你还没评论过</div>';
  } else if (state.profileTab === 'followers') {
    content = followers.length ? followers.map((u) => `<div class="card post-meta" style="margin-bottom:10px" onclick="openUser('${js(u.id)}')">
      ${avatar(u, 40)}<div><b>${esc(u.nickname)}${badges(u)}</b><span>@${esc(u.id)}</span></div></div>`).join('') : '<div class="empty">还没有人关注你</div>';
  } else {
    content = following.length ? following.map((u) => `<div class="card post-meta" style="margin-bottom:10px" onclick="openUser('${js(u.id)}')">
      ${avatar(u, 40)}<div><b>${esc(u.nickname)}${badges(u)}</b><span>@${esc(u.id)}</span></div>
      <button class="btn" style="margin-left:auto" onclick="event.stopPropagation();doFollow('${js(u.id)}', this)">已关注</button></div>`).join('') : '<div class="empty">你还没关注任何人</div>';
  }
  const regLabel = me.regNo ? `<span class="reg-no">NO.${me.regNo}</span>` : '';
  $('#main').innerHTML = `
    <div class="card">
      <div class="profile-head">
        ${avatar(me, 64, false)}
        <div><h2>${regLabel}${esc(me.nickname)}${badges(me)}</h2>
          <div class="profile-stats"><span>@${esc(me.id)}</span><span>${posts.length} 帖</span><span>${comments.length} 评论</span><span>${following.length} 关注</span><span>${followers.length} 粉丝</span></div>
        </div>
        <div class="profile-actions">
          <button class="btn" onclick="go('messages')">查看消息${unread ? ` (${unread})` : ''}</button>
          ${isAdmin ? '<button class="btn" onclick="showAdminTools()">管理员工具</button>' : ''}
          <button class="btn" onclick="showEditBio()">编辑资料</button>
          <button class="btn" onclick="logout()">退出登录</button>
        </div>
      </div>
      <div class="bio-line" onclick="showEditBio()">${me.bio ? esc(me.bio) : '<span class="muted">点这里写个人简介…</span>'}</div>
      ${!me.gold ? `<div class="gold-apply" onclick="showGoldApply()">✦ 申请金标认证（@管理员 审核）</div>` : `<div class="gold-done">✦ 已认证：${esc(me.gold)}（不可修改）</div>`}
    </div>
    <div class="tabs">
      <button class="${state.profileTab === 'posts' ? 'active' : ''}" onclick="switchProfile('posts')">发过的帖</button>
      <button class="${state.profileTab === 'comments' ? 'active' : ''}" onclick="switchProfile('comments')">评过的论</button>
      <button class="${state.profileTab === 'following' ? 'active' : ''}" onclick="switchProfile('following')">关注的人</button>
      <button class="${state.profileTab === 'followers' ? 'active' : ''}" onclick="switchProfile('followers')">粉丝</button>
    </div>
    ${content}`;
}
function switchProfile(tab) { state.profileTab = tab; renderProfile(); }
function logout() { logoutLocal(); go('home'); }

// ---------- 编辑资料：头像 / 简介 / 密码 ----------
function showEditBio() {
  const cur = me.bio || '';
  $('#modalRoot').innerHTML = `
    <div class="modal-mask" onclick="if(event.target===this)closeAuth()"><div class="modal">
      <h2>编辑资料</h2>
      <div class="field"><label>头像</label>
        <div class="avatar-edit">${avatar(me, 54, false)}<label class="file-btn">更换头像<input type="file" id="avatarInput" accept="image/*" hidden onchange="uploadAvatar(this)"></label></div>
      </div>
      <div class="field"><label>个人简介（最多 200 字）</label>
        <textarea id="bioInput" maxlength="200" placeholder="介绍一下自己…">${esc(cur)}</textarea>
        <div class="hint" style="text-align:right"><span id="bioCount">${cur.length}</span>/200</div>
      </div>
      <div id="editMsg" class="hint"></div>
      <button class="btn primary" onclick="saveBio()">保存简介</button>
      <hr style="border:0;border-top:1px solid var(--border);margin:18px 0">
      <div class="field"><label>修改密码（需填旧密码）</label>
        <input type="password" id="oldPwd" placeholder="旧密码">
        <input type="password" id="newPwd" placeholder="新密码（至少 4 位）" style="margin-top:8px">
      </div>
      <button class="btn" onclick="savePassword()">修改密码</button>
      <button class="btn" style="margin-top:8px" onclick="closeAuth()">关闭</button>
    </div></div>`;
  const ta = $('#bioInput');
  ta.addEventListener('input', () => { $('#bioCount').textContent = ta.value.length; });
}
// 压缩头像：最大边 512px，循环降质量直到 <500KB（允许适度模糊）
function compressAvatar(file) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      try {
        const max = 512;
        let w = img.width, h = img.height;
        if (w > max || h > max) { const r = Math.min(max / w, max / h); w = Math.round(w * r); h = Math.round(h * r); }
        const canvas = document.createElement('canvas');
        canvas.width = w; canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, w, h);
        let quality = 0.82;
        for (let i = 0; i < 8; i++) {
          const dataUrl = canvas.toDataURL('image/jpeg', quality);
          const bytes = Math.round((dataUrl.length - dataUrl.indexOf(',') - 1) * 3 / 4);
          if (bytes <= 500 * 1024) {
            // dataURL 转 File
            const bin = atob(dataUrl.split(',')[1]);
            const arr = new Uint8Array(bin.length);
            for (let j = 0; j < bin.length; j++) arr[j] = bin.charCodeAt(j);
            resolve(new File([arr], 'avatar.jpg', { type: 'image/jpeg' }));
            URL.revokeObjectURL(url);
            return;
          }
          quality -= 0.1;
          if (quality < 0.1) break;
        }
        // 极端情况：再缩小尺寸
        const canvas2 = document.createElement('canvas');
        canvas2.width = 256; canvas2.height = 256;
        canvas2.getContext('2d').drawImage(img, 0, 0, 256, 256);
        const tiny = canvas2.toDataURL('image/jpeg', 0.6);
        const bin = atob(tiny.split(',')[1]); const arr = new Uint8Array(bin.length);
        for (let j = 0; j < bin.length; j++) arr[j] = bin.charCodeAt(j);
        resolve(new File([arr], 'avatar.jpg', { type: 'image/jpeg' }));
        URL.revokeObjectURL(url);
      } catch (e) { URL.revokeObjectURL(url); reject(e); }
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('图片读取失败')); };
    img.src = url;
  });
}
async function uploadAvatar(input) {
  const file = input.files[0];
  if (!file) return;
  const msg = $('#editMsg');
  if (file.size > 1024 * 1024) { msg.style.color = 'var(--danger)'; msg.textContent = '头像原图不能超过 1MB'; input.value = ''; return; }
  msg.textContent = '头像压缩中…';
  if (!lock('avatar')) { input.value = ''; return; }
  try {
    const small = await compressAvatar(file);
    msg.textContent = '头像上传中…';
    const form = new FormData(); form.append('file', small);
    const r = await api('/api/upload', { method: 'POST', body: form });
    await api('/api/avatar', { method: 'POST', body: JSON.stringify({ url: API + r.url }) });
    me.avatar = API + r.url;
    msg.style.color = 'var(--primary)'; msg.textContent = '头像已更新（已压缩）';
    renderHeader();
    const box = $('.avatar-edit'); if (box) box.innerHTML = `${avatar(me, 54, false)}<label class="file-btn">更换头像<input type="file" id="avatarInput" accept="image/*" hidden onchange="uploadAvatar(this)"></label>`;
  } catch (e) { msg.textContent = e.message; } finally { unlock('avatar'); input.value = ''; }
}
async function saveBio() {
  const msg = $('#editMsg'); msg.style.color = 'var(--danger)';
  if (!lock('bio')) return;
  try {
    const r = await api('/api/bio', { method: 'POST', body: JSON.stringify({ bio: $('#bioInput').value }) });
    me.bio = r.bio; msg.style.color = 'var(--primary)'; msg.textContent = '简介已保存';
    setTimeout(() => { closeAuth(); renderProfile(); }, 400);
  } catch (e) { msg.textContent = e.message; } finally { unlock('bio'); }
}
async function savePassword() {
  const msg = $('#editMsg'); msg.style.color = 'var(--danger)';
  const oldPassword = $('#oldPwd').value, newPassword = $('#newPwd').value;
  if (!oldPassword || !newPassword) return (msg.textContent = '旧密码和新密码都要填');
  if (!lock('pwd')) return;
  try {
    const r = await api('/api/password', { method: 'POST', body: JSON.stringify({ oldPassword, newPassword }) });
    msg.style.color = 'var(--primary)'; msg.textContent = r.message;
    $('#oldPwd').value = ''; $('#newPwd').value = '';
  } catch (e) { msg.textContent = e.message; } finally { unlock('pwd'); }
}

// ---------- 金标认证申请 ----------
function showGoldApply() {
  if (!requireLogin()) return;
  if (me.gold) return alert('你已通过金标认证，内容不可修改');
  $('#modalRoot').innerHTML = `
    <div class="modal-mask" onclick="if(event.target===this)closeAuth()"><div class="modal">
      <h2>申请金标认证</h2>
      <pre class="tpl-box small">${esc(GOLD_TEMPLATE(me.id, me.nickname))}</pre>
      <div class="hint" style="margin:10px 0">提交后会自动 @管理员 审核，通过后名字旁显示金色 V。<b style="color:var(--danger)">一旦认证，内容不可修改。</b>完整说明见顶部「说明」。</div>
      <div class="field"><label>金标内容（最多 40 字，例如：万维局浏览器作者）</label>
        <input type="text" id="goldText" maxlength="40" placeholder="输入认证头衔…"></div>
      <div id="goldMsg" class="hint"></div>
      <button class="btn primary" onclick="submitGold()">提交申请（@管理员）</button>
      <button class="btn" style="margin-top:8px" onclick="closeAuth()">关闭</button>
    </div></div>`;
}
async function submitGold() {
  const msg = $('#goldMsg'); msg.style.color = 'var(--danger)';
  const text = $('#goldText').value.trim();
  if (!text) return (msg.textContent = '金标内容不能为空');
  if (!lock('goldreq')) return;
  try {
    const r = await api('/api/gold/request', { method: 'POST', body: JSON.stringify({ text }) });
    msg.style.color = 'var(--primary)'; msg.textContent = r.message;
    setTimeout(closeAuth, 900);
  } catch (e) { msg.textContent = e.message; } finally { unlock('goldreq'); }
}

// ---------- 登录 / 注册 ----------
let authModeValue = 'login';
function showAuth() {
  $('#modalRoot').innerHTML = `
    <div class="modal-mask" onclick="if(event.target===this)closeAuth()"><div class="modal">
      <h2>登录 / 注册</h2>
      <div class="tabs"><button id="tabLogin" onclick="setAuthMode('login')">登录</button><button id="tabReg" onclick="setAuthMode('reg')">注册</button></div>
      <div id="authFields"></div><div id="authMsg" class="hint"></div>
    </div></div>`;
  setAuthMode('login');
}
function closeAuth() { $('#modalRoot').innerHTML = ''; }
function setAuthMode(mode) {
  authModeValue = mode;
  $('#tabLogin').className = mode === 'login' ? 'active' : '';
  $('#tabReg').className = mode === 'reg' ? 'active' : '';
  const extra = mode === 'reg' ? `<div class="field"><label>昵称（展示用）</label><input type="text" id="fNick" placeholder="同学们看到的名字"></div>` : '';
  $('#authFields').innerHTML = `
    <div class="field"><label>ID</label><input type="text" id="fId" placeholder="你的账号"></div>
    <div class="field"><label>密码</label><input type="password" id="fPwd" placeholder="至少 4 位"></div>
    ${extra}<button class="btn primary" onclick="submitAuth()">${mode === 'login' ? '登录' : '注册'}</button>`;
}
async function submitAuth() {
  const id = $('#fId').value.trim(), password = $('#fPwd').value;
  const msg = $('#authMsg'); msg.style.color = 'var(--danger)'; msg.textContent = '';
  if (!id || !password) return (msg.textContent = 'ID 和密码都要填');
  if (!lock('auth')) return;
  try {
    let r;
    if (authModeValue === 'reg') {
      const nickname = $('#fNick').value.trim();
      if (!nickname) return (msg.textContent = '昵称也要填');
      // 注册接口已直接返回 token，一步到位进入账号
      r = await api('/api/register', { method: 'POST', body: JSON.stringify({ id, password, nickname }) });
    } else {
      r = await api('/api/login', { method: 'POST', body: JSON.stringify({ id, password }) });
    }
    token = r.token; me = r.user;
    localStorage.setItem('forum_token', token);
    unread = r.unread || 0; isAdmin = !!r.isAdmin;
    closeAuth();
    await render();
    checkBottleInbox(); // 登录后若有漂流瓶立即弹出
    if (pendingLike) {
      const pl = pendingLike; pendingLike = null;
      const btn = document.querySelector(`.btn-like[data-like-type="${pl.type}"][data-like-id="${pl.id}"]`);
      if (btn) await doLike(pl.type, pl.id, btn);
    }
  } catch (e) { msg.textContent = e.message; } finally { unlock('auth'); }
}

// ---------- 在线状态 ----------
function fmtDuration(ms) {
  if (!ms || ms < 0) ms = 0;
  const min = Math.floor(ms / 60000);
  if (min < 1) return '不到 1 分钟';
  if (min < 60) return `${min} 分钟`;
  const h = Math.floor(min / 60), m = min % 60;
  if (h < 24) return m ? `${h} 小时 ${m} 分钟` : `${h} 小时`;
  const d = Math.floor(h / 24), hh = h % 24;
  return hh ? `${d} 天 ${hh} 小时` : `${d} 天`;
}
// 心跳：登录后每 60 秒上报一次活跃（后端还有 60 秒节流）
function startPing() {
  const doPing = () => { if (token) api('/api/ping', { method: 'POST', body: '{}' }).catch(() => {}); };
  doPing();
  setInterval(() => { if (document.visibilityState === 'visible') doPing(); }, 3 * 60 * 1000); // 3分钟，省KV额度
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') doPing(); });
}
// 在线状态文字（用于用户主页）
function presenceText(p) {
  if (!p || !p.visible) return '<span class="presence unknown">在线状态仅好友可见</span>';
  if (p.online) {
    const dur = fmtDuration((p.serverNow || Date.now()) - p.sessionStart);
    return `<span class="presence online">● 在线 · 已上线 ${dur}</span>`;
  }
  const downMs = p.lastSeen ? ((p.serverNow || Date.now()) - p.lastSeen) : 0;
  const sessMs = p.sessionStart && p.lastSeen ? (p.lastSeen - p.sessionStart) : 0;
  return `<span class="presence offline">○ 离线 · 已下线 ${fmtDuration(downMs)}${sessMs ? `（上次在线 ${fmtDuration(sessMs)}）` : ''}</span>`;
}

// ---------- 启动 ----------
async function init() {
  if (token) {
    try { const info = await api('/api/me'); me = info.user; unread = info.unread; isAdmin = info.isAdmin; }
    catch (e) { logoutLocal(); }
  }
  document.querySelectorAll('#nav button').forEach((b) => { b.onclick = () => go(b.dataset.tab); });
  await render();
  checkBottleInbox(); // 有漂来的瓶子就弹出
  startPing(); // 启动在线心跳
}
init();
