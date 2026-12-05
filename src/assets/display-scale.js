(function () {
  var ua = navigator.userAgent || '';
  var tablet = /iPad|Tablet|PlayBook|Silk/i.test(ua);
  var phone = !tablet && (/iPhone|iPod|Windows Phone|IEMobile|\bPhone\b|\bMobi(?:le)?\b|webOS|BlackBerry|BB10/i.test(ua)
    || (navigator.userAgentData && navigator.userAgentData.mobile === true));
  // 窄窗口（<= 600px）也按手机处理：这样桌面浏览器开个窄窗口、或者某些
  // 不认手机 UA 的壳浏览器，都不会套上桌面那套 0.9 缩放导致横向溢出。
  var narrow = (window.innerWidth || 100000) <= 600;
  var scale = (phone || narrow) ? '1' : '0.9';
  document.documentElement.style.setProperty('--ui-scale', scale);
  document.documentElement.style.setProperty('zoom', scale);
  document.documentElement.dataset.deviceKind = (phone || narrow) ? 'phone' : 'other';
}());
