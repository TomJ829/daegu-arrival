// 화면을 닫아도 푸시 알림을 보여준다.
self.addEventListener("push", (event) => {
  const { body, ask } = event.data?.json() ?? { body: "도착 알림이 있습니다." };
  // 탔는지 묻는 알림에는 대답 버튼을 단다. 버튼을 지원하지 않는 아이폰에서는 알림을 누르면 앱에서 대답한다.
  const question = ask ? { data: { ask }, tag: `ask-${ask}`, renotify: true, requireInteraction: true, actions: [{ action: "yes", title: "탔어요" }, { action: "no", title: "못 탔어요" }] } : {};
  event.waitUntil(self.registration.showNotification("대구 도착 알림", { body, icon: "icon-192.png", badge: "icon-192.png", vibrate: [200, 100, 200], ...question }));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const id = event.notification.data?.ask, answer = id && event.action ? { id, boarded: event.action === "yes" } : null;
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    if (!windows.length) return self.clients.openWindow(answer ? `./#boarding=${id}:${event.action}` : "./");
    if (answer) windows[0].postMessage({ boarding: answer });
    return windows[0].focus();
  })());
});
