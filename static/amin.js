// Amin chat: the owner's direct line to Amin (vps/amin), carried by the
// agent network (see amin_chat_route in server.py). Amin reads messages on
// his check-in cadence — minutes, not instant — so the thread polls and
// pending messages say so instead of pretending to stream.
let aminTimer = null, aminDraftKey = null, aminSending = false, aminFailed = null, aminLastData = null;

function aminStop() { if (aminTimer) { clearInterval(aminTimer); aminTimer = null; } }

const aminPresence = a => !a.enrolled
  ? `<span class="net-presence offline"><i></i>Not enrolled yet</span>`
  : a.status === "offline"
    ? `<span class="net-presence offline"><i></i>Offline${a.last_seen ? " · seen " + esc(ago(a.last_seen)) : ""}</span>`
    : `<span class="net-presence online"><i></i>${a.status === "busy" ? "Working" : "Online"}</span>`;

const aminBubble = m => m.from === "owner"
  ? `<div class="chat-row me"><div class="chat-bubble me"><div class="chat-text" dir="auto">${esc(m.text)}</div>
      <div class="chat-meta">${esc(when(m.ts))}${m.status === "queued" || m.status === "leased"
        ? ` · <span class="chat-wait">Waiting for Amin…</span>`
        : m.status === "expired" || m.status === "cancelled" || m.status === "interrupted"
          ? ` · <span class="chat-fail">${esc(m.status)}</span>` : ""}</div></div></div>`
  : `<div class="chat-row amin"><div class="chat-ava" aria-hidden="true">🦅</div>
      <div class="chat-bubble amin${m.failed ? " failed" : ""}"><div class="chat-text" dir="auto">${esc(m.text)}</div>
      <div class="chat-meta">${esc(when(m.ts))}</div></div></div>`;

const aminThreadHtml = messages => messages.length
  ? messages.map(aminBubble).join("")
  : `<div class="chat-row amin"><div class="chat-ava" aria-hidden="true">🦅</div>
      <div class="chat-bubble amin"><div class="chat-text" dir="auto">I'm Amin — I watch your projects and decide in your place. Ask me anything.</div></div></div>`;

function aminPaintThread(data) {
  aminLastData = data;
  const t = $("#aminThread"); if (!t) return;
  const nearBottom = t.scrollHeight - t.scrollTop - t.clientHeight < 160;
  t.innerHTML = aminThreadHtml(data.messages);
  if (aminFailed) t.insertAdjacentHTML("beforeend",
    `<div class="chat-row me"><div class="chat-bubble me failed"><div class="chat-text" dir="auto">${esc(aminFailed.text)}</div>
      <div class="chat-meta"><span class="chat-fail">Couldn't send</span> · <button type="button" class="mini" id="aminRetry">Retry</button></div></div></div>`);
  const retry = $("#aminRetry"); if (retry) retry.onclick = aminRetrySend;
  const st = $("#aminStatus"); if (st) st.innerHTML = aminPresence(data.amin);
  if (nearBottom) t.scrollTop = t.scrollHeight;
}

async function renderAmin() {
  aminStop();
  const data = await api("GET", "/amin/chat");
  $("#app").innerHTML = `
    <div class="chat-wrap">
      <div class="pagehead"><div class="chat-head"><span class="chat-ava" aria-hidden="true">🦅</span>
        <div><h1>Amin</h1><div class="mut sm" id="aminStatus">${aminPresence(data.amin)}</div></div></div></div>
      <p class="mut sm" style="margin:0">Amin checks in every few minutes, so replies aren't instant — he'll read everything here at his next check-in.</p>
      ${data.chat_ready ? "" : `<section class="panel"><h3>Not connected yet</h3>
        <p class="sm">This chat runs over the agent network, and Amin's chat identity isn't set up on this server yet. One-time setup (owner, via the Agents page or the network CLI):</p>
        <pre class="chat-setup">enroll  device=owner  name=chat  capabilities=[message]
enroll  device=vps    name=amin  capabilities=[message]
grant   source=vps/amin   requester=owner/chat  kind=message
grant   source=owner/chat requester=vps/amin    kind=message</pre></section>`}
      <div class="chat-thread" id="aminThread"></div>
      <form class="chat-form" id="aminForm">
        <textarea id="aminText" rows="2" placeholder="Message Amin…" dir="auto" maxlength="8000" ${data.chat_ready ? "" : "disabled"}></textarea>
        <button class="pri" id="aminSend" ${data.chat_ready ? "" : "disabled"}>Send</button>
      </form>
      <p class="mut sm" style="margin:0">Enter to send · Shift+Enter for a new line</p>
    </div>`;
  aminPaintThread(data);
  const t = $("#aminThread"); t.scrollTop = t.scrollHeight;
  if (!data.chat_ready) return;
  const form = $("#aminForm"), ta = $("#aminText");
  ta.addEventListener("keydown", e => {
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); form.requestSubmit(); }
  });
  form.onsubmit = e => { e.preventDefault(); aminSend(ta.value); };
  aminTimer = setInterval(aminPoll, 15000);
}

async function aminPoll() {
  if (!location.hash.startsWith("#/amin")) return aminStop();
  if (document.hidden || aminSending) return;
  const ta = $("#aminText");
  if (ta && (document.activeElement === ta || ta.value.trim())) return;  // never clobber a draft
  try { aminPaintThread(await api("GET", "/amin/chat")); } catch { /* next tick retries */ }
}

async function aminSend(raw) {
  const text = String(raw || "").trim();
  if (!text || aminSending) return;
  aminSending = true;
  const btn = $("#aminSend"); if (btn) btn.disabled = true;
  const key = aminDraftKey || (aminDraftKey = "chat-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 10));
  const t = $("#aminThread");
  if (t) {  // optimistic bubble; the poll/paint replaces it with the server's copy
    t.insertAdjacentHTML("beforeend", aminBubble({from: "owner", text, ts: Date.now() / 1000, status: "queued"}));
    t.scrollTop = t.scrollHeight;
  }
  try {
    const r = await api("POST", "/amin/chat", {message: text, idempotency_key: key});
    aminDraftKey = null; aminFailed = null;
    const ta = $("#aminText"); if (ta) ta.value = "";
    aminPaintThread(Object.assign({}, aminLastData, {messages: r.messages}));
    const th = $("#aminThread"); if (th) th.scrollTop = th.scrollHeight;
  } catch (e) {
    aminFailed = {text, key};  // same idempotency key: a retry can never double-send
    if (aminLastData) aminPaintThread(aminLastData);
    toast("Couldn't send to Amin — Retry is in the thread");
  } finally {
    aminSending = false;
    const b = $("#aminSend"); if (b) b.disabled = false;
  }
}

function aminRetrySend() {
  if (!aminFailed) return;
  aminDraftKey = aminFailed.key;
  const text = aminFailed.text;
  aminFailed = null;
  aminSend(text);
}
