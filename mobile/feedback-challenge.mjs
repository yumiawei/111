export function mountFeedbackChallenge(host, setToken, setError, channel) {
  const site = channel === '111' || channel === '2222' ? channel : 'xinyuan330';
  const challengePage = new URL(`https://wq70.github.io/${site}/feedback-mobile-verification.html`);
  const frame = document.createElement('iframe');
  frame.title = '反馈安全验证';
  frame.src = challengePage.href;
  frame.style.cssText = 'display:block;width:100%;height:115px;border:0';
  const { port1, port2 } = new MessageChannel();
  const timeout = setTimeout(() => setError('安全验证未加载，请检查网络后重试。'), 20000);
  port1.onmessage = ({ data }) => {
    if (!data || !host.isConnected) return;
    clearTimeout(timeout);
    if (data.type === 'ready') return;
    if (data.type === 'token' && typeof data.token === 'string') setToken(data.token);
    if (data.type === 'expired') setToken('');
    if (data.type === 'error') setError('安全验证未通过，请重试。');
  };
  frame.addEventListener('load', () => {
    frame.contentWindow.postMessage({ type: 'ephone-mobile-feedback' }, challengePage.origin, [port2]);
  }, { once: true });
  host.appendChild(frame);
  return () => {
    clearTimeout(timeout);
    port1.close();
    frame.remove();
  };
}
