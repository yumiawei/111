(() => {
  const updateRow = document.getElementById('check-update-btn')?.closest('.settings-item');
  const version = window.EPhoneAndroidVersion;
  if (!updateRow || !version?.versionName || document.getElementById('android-app-version')) return;

  const row = document.createElement('div');
  row.id = 'android-app-version';
  row.className = 'settings-item';

  const label = document.createElement('span');
  label.textContent = '当前 APK 版本';
  const value = document.createElement('span');
  value.className = 'settings-right';
  value.textContent = version.versionName;

  row.append(label, value);
  updateRow.before(row);
})();
