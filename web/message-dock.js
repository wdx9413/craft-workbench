// 只列提醒，用户点击处理后才派发。
export function mountMessageDock({ api, notify, fail, esc, icon }) {
  var POLL_MS = 15000;
  var host = document.createElement('div');
  host.id = 'message-dock';
  host.className = 'message-dock';
  document.body.appendChild(host);
  var current = [];
  function card(m) {
    var from = esc(m.from || '未知来源');
    var subject = esc(m.subject || '(无主题)');
    var priority = m.priority === 'high' ? '<span class="msg-prio high">高</span>' : '';
    var body = from + ' · ' + subject;
    return '<div class="msg-card" data-msg-id="' + esc(m.id) + '">' +
      '<span class="msg-lead">' + icon('inbox') + '</span>' +
      '<div class="msg-main"><span class="msg-title">' + '领航员提醒' + priority + '</span>' +
      '<span class="msg-sub">' + body + '</span></div>' +
      '<div class="msg-actions">' +
      '<button class="btn sm" type="button" data-msg-read="' + esc(m.id) + '">标记已读</button>' +
      '<button class="btn sm" type="button" data-msg-process="' + esc(m.id) + '">智能处理</button>' +
      '</div></div>';
  }

  function render() {
    host.setAttribute('data-mode','pilot');
    host.innerHTML = current.length ? '<div class="msg-pilot">' + current.slice(0,3).map(card).join('') + '</div>' : '';
    bind();
  }

  function bind() {
    host.querySelectorAll('[data-msg-read]').forEach(function (btn) {
      btn.onclick = function () {
        var id = btn.getAttribute('data-msg-read');
        api('/api/workbench/messages/' + encodeURIComponent(id) + '/read', { method: 'POST', body: {} })
          .then(function () { current = current.filter(function (m) { return m.id !== id; }); render(); }).catch(fail);
      };
    });
    host.querySelectorAll('[data-msg-process]').forEach(function (btn) {
      btn.onclick = function () {
        var id = btn.getAttribute('data-msg-process');
        // On-demand AI: dispatch a Pilot turn (Mainer -> Worker) only here;
        // basic listing/rendering above never spends a token.
        api('/api/workbench/messages/process-intent', { method: 'POST', body: { id: id } })
          .then(function (result) {
            if (result && result.dispatched === false) {
              // Coordinator 在等一个人工决定（例如两个同样可能的目录），
              // 不能谎称已派发，也不能把消息从待办里悄悄抹掉。
              var qs = result.questions || [];
              var hint = qs.length && qs[0].options && qs[0].options.length
                ? '候选：' + qs[0].options.join(' / ') : '请在领航员里补充目录后重试';
              notify('领航员需要你先确认：' + hint);
              return;
            }
            notify('已派发领航员处理这条消息，Worker 将按需生成摘要或回复草稿');
            current = current.filter(function (m) { return m.id !== id; }); render();
          }).catch(fail);
      };
    });
  }

  function poll() {
    api('/api/workbench/messages/list?unread_only=true').then(function (result) {
      var items = (result && result.items) || [];
      current = items;
      render();
    }).catch(function () { /* 离线时静默，不打断工作 */ });
  }

  poll();
  var timer = setInterval(poll, POLL_MS);
  return { stop: function () { clearInterval(timer); host.remove(); }, refresh: poll, resurface: render };
}
