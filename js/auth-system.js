// 本部署已移除开机登录（原「Unlock My Heart」账号验证）。
// 原脚本在本地标记 ephone_auth==='true' 时的放行路径为：
//   #intro-screen 设为 display:none、#ephone-auth-screen 加上 hidden 类、
//   #phone-screen 设为 display:block。本存根在加载时直接复现该放行状态，
//   不再向作者服务器发送任何验证请求。
(function () {
  'use strict';

  function unlock() {
    try {
      localStorage.setItem('ephone_auth', 'true');
    } catch (e) { /* 标记写不进去也不影响放行 */ }

    var introScreen = document.getElementById('intro-screen');
    var authScreen = document.getElementById('ephone-auth-screen');
    var phoneScreen = document.getElementById('phone-screen');

    if (introScreen) introScreen.style.display = 'none';
    if (authScreen) authScreen.classList.add('hidden');
    if (phoneScreen) phoneScreen.style.display = 'block';
  }

  // 与原脚本一致的退出入口：清除标记并刷新（刷新后仍会直接放行）。
  window.ephoneLogout = function () {
    try {
      localStorage.removeItem('ephone_auth');
    } catch (e) { /* 忽略 */ }
    location.reload();
  };

  // 本脚本位于文档末尾，三个界面元素此时已存在；万一找不到则等 DOM 就绪后重试一次。
  if (document.getElementById('phone-screen')) {
    unlock();
  } else {
    document.addEventListener('DOMContentLoaded', unlock);
  }
})();
