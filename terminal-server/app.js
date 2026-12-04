// app.js — CHE DO LENH, KHONG Socket.IO, KHONG polling.
// Go lenh -> bam Enter -> POST /api/run (1 request/lenh) -> hien output.
// Go phim hien ngay tai cho (local echo), khong doi server.
// Lich su lenh: mui ten len/xuong. Ctrl-C: huy lenh dang chay / xoa dong.
// Ctrl-L: xoa man hinh. `cd` doi thu muc lam viec (luu o client).
// KHONG chay duoc: vim/nano/less/top/ssh, Tab hoan thanh, Ctrl-R.
const terminal = new Terminal({ cursorBlink: true, fontFamily: 'Consolas, monospace', fontSize: 14, scrollback: 5000, theme: { background: '#0c1016', foreground: '#d5deeb', cursor: '#8ae6b0' } });
const fit = new FitAddon.FitAddon();
terminal.loadAddon(fit); terminal.open(document.getElementById('terminal')); fit.fit();

const status = document.getElementById('status');
const WORKSPACE = '/home/hatch/workspace';
let previousCwd = null;
let cwd = WORKSPACE;            // '' = goc workspace, hien thi la ~
let line = '', cursor = 0;
let history = [], historyIdx = -1, savedLine = '';
let running = false;

function displayCwd() { return cwd; }
function prompt() { return 'hatch@Muse:' + displayCwd() + '$ '; }

function redraw() {
  // Viet lai dong hien tai: ve dau dong, in prompt + line, xoa den cuoi dong, dat lai con tro.
  terminal.write('\r\x1b[K' + prompt() + line + '\x1b[' + (prompt().length + cursor + 1) + 'G');
}
function newPrompt() { line = ''; cursor = 0; historyIdx = -1; terminal.write('\r\n' + prompt()); }
function print(text) { terminal.write(text.replace(/\n/g, '\r\n')); }

function clearTerminal() {
  // Queue clearing after pending output, and remove scrollback as well.
  terminal.write('\x1b[2J\x1b[3J\x1b[H');
  if (!running) redraw();
  terminal.focus();
}

async function postRun(command, runCwd) {
  const res = await fetch('/api/run', {
    method: 'POST', credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ command, cwd: runCwd || undefined, timeoutMs: 30000 }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
  return data;
}
async function runCommand(raw) {
  const cmd = raw.trim();
  if (!cmd) { newPrompt(); return; }
  history.push(raw); historyIdx = -1; savedLine = '';
  if (cmd === 'clear' || cmd === 'cls') {
    line = ''; cursor = 0;
    clearTerminal();
    return;
  }
  terminal.write('\r\n');
  // Let Bash resolve home, quoted paths, relative paths and symlinks.
  const cdMatch = /^\s*cd(?:\s+(.+?))?\s*$/.exec(cmd);
  if (cdMatch) {
    running = true; status.textContent = 'Đang đổi thư mục…';
    try {
      let target = (cdMatch[1] || '').trim();
      if (target === '-') {
        if (!previousCwd) throw Error('Chưa có thư mục trước đó');
        target = "'" + previousCwd.replaceAll("'", "'\\''") + "'";
      }
      const data = await postRun('cd ' + (target ? '-- ' + target : '') + ' >/dev/null && pwd -P', cwd);
      if (data.exitCode !== 0 || data.error || data.timedOut) throw Error(data.stderr || data.error || 'Không thể đổi thư mục');
      const next = data.stdout.replace(/\r?\n$/, '');
      if (!next.startsWith('/')) throw Error('Server trả về đường dẫn không hợp lệ');
      previousCwd = cwd; cwd = next;
    } catch (error) { print('cd: ' + error.message + '\r\n'); }
    finally { running = false; status.textContent = 'Chế độ lệnh — gõ lệnh rồi Enter'; newPrompt(); terminal.focus(); }
    return;
  }
  running = true; status.textContent = 'Đang chạy…';
  try {
    const data = await postRun(cmd, cwd);
    if (data.stdout) print(data.stdout);
    if (data.stderr) print(data.stderr);
    if (data.timedOut) print('\r\n(Hết thời gian 30s, đã dừng lệnh.)\r\n');
    else if (data.signal) print('\r\n(Lệnh bị dừng: ' + data.signal + ')\r\n');
  } catch (e) {
    print('Lỗi: ' + (e.message || e) + '\r\n');
    if (/401/.test(e.message)) status.textContent = 'Hết phiên — tải lại trang để đăng nhập lại.';
  } finally {
    running = false; status.textContent = 'Chế độ lệnh — gõ lệnh rồi Enter';
    newPrompt(); terminal.focus();
  }
}
terminal.onData((data) => {
  if (data === '\x0c') { clearTerminal(); return; } // Ctrl-L
  if (running) {
    if (data === '\x03') { // Ctrl-C khi dang chay: huy lenh
      fetch('/api/cancel', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: '{}' }).catch(() => { });
      terminal.write('^C');
    }
    return;
  }
  if (data === '\r') { const cmd = line; runCommand(cmd); return; } // POST data khi Enter
  if (data === '\x03') { terminal.write('^C'); newPrompt(); return; } // Ctrl-C: xoa dong
  if (data === '\x7f') { // Backspace
    if (cursor > 0) { line = line.slice(0, cursor - 1) + line.slice(cursor); cursor--; redraw(); }
    return;
  }
  if (data === '\x1b[3~') { // Delete
    if (cursor < line.length) { line = line.slice(0, cursor) + line.slice(cursor + 1); redraw(); }
    return;
  }
  if (data === '\x1b[D') { if (cursor > 0) { cursor--; redraw(); } return; } // mui trai
  if (data === '\x1b[C') { if (cursor < line.length) { cursor++; redraw(); } return; } // mui phai
  if (data === '\x01' || data === '\x1b[H') { cursor = 0; redraw(); return; } // Home / Ctrl-A
  if (data === '\x05' || data === '\x1b[F') { cursor = line.length; redraw(); return; } // End / Ctrl-E
  if (data === '\x1b[A') { // lich su: len
    if (!history.length) return;
    if (historyIdx === -1) { savedLine = line; historyIdx = history.length - 1; }
    else if (historyIdx > 0) historyIdx--;
    line = history[historyIdx]; cursor = line.length; redraw(); return;
  }
  if (data === '\x1b[B') { // lich su: xuong
    if (historyIdx === -1) return;
    if (historyIdx < history.length - 1) { historyIdx++; line = history[historyIdx]; }
    else { historyIdx = -1; line = savedLine; }
    cursor = line.length; redraw(); return;
  }
  if (/^[\x20-\x7e]+$/.test(data)) { // ky tu thuong: hien ngay
    line = line.slice(0, cursor) + data + line.slice(cursor); cursor += data.length; redraw();
  }
});
terminal.onResize(() => { fit.fit(); });
document.getElementById('terminal').addEventListener('pointerdown', () => terminal.focus());
new ResizeObserver(() => fit.fit()).observe(document.getElementById('terminal'));
document.getElementById('reconnect').onclick = () => location.reload();
document.getElementById('clear').onclick = clearTerminal;

terminal.write(prompt());
status.textContent = 'Chế độ lệnh — gõ lệnh rồi Enter';
terminal.focus();
