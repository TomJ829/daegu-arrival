// 화면에 쓰는 그림. 글꼴을 내려받지 않도록 SVG로 넣어 둔다.
const line = (d) => `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;

export const ICONS = {
  back: line('<path d="M20 12H4m7-7-7 7 7 7"/>'),
  close: line('<path d="m6 6 12 12M18 6 6 18"/>'),
  next: line('<path d="m9 5 7 7-7 7"/>'),
  up: line('<path d="M4 12h16m-7-7 7 7-7 7"/>'),
  down: line('<path d="M20 12H4m7-7-7 7 7 7"/>'),
  search: line('<circle cx="10.500" cy="10.500" r="6.500"/><path d="m15.500 15.500 5 5"/>'),
  clock: line('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.500 2"/>'),
  target: line('<circle cx="12" cy="12" r="6.500"/><circle cx="12" cy="12" r="1.500" fill="currentColor"/><path d="M12 2v3.500M12 18.500V22M2 12h3.500M18.500 12H22"/>'),
  refresh: line('<path d="M20 11a8 8 0 1 0-2.300 6.300M20 4v7h-7"/>'),
  route: line('<circle cx="6" cy="19" r="2.500"/><circle cx="18" cy="5" r="2.500"/><path d="M8.500 19H15a3.500 3.500 0 0 0 0-7H9a3.500 3.500 0 0 1 0-7h6.500"/>'),
  alert: line('<circle cx="12" cy="12" r="9"/><path d="M12 7.500v5.500M12 16.500v.1"/>'),
  check: line('<circle cx="12" cy="12" r="9"/><path d="m8 12.500 2.700 2.700L16 9.500"/>'),
  eye: line('<path d="M2.500 12S6 5.500 12 5.500 21.500 12 21.500 12 18 18.500 12 18.500 2.500 12 2.500 12z"/><circle cx="12" cy="12" r="3"/>'),
  pin: line('<path d="M12 21s7-6.200 7-11.500a7 7 0 0 0-14 0C5 14.800 12 21 12 21z"/><circle cx="12" cy="9.500" r="2.500"/>'),
  walk: line('<circle cx="13" cy="4.500" r="1.500"/><path d="m9 21 2.500-6 2.500 2.500V21M7.500 12l1.500-3.500 3.500-1 2.500 4 3 1M12 8l-1 6"/>'),
  bus: line('<rect x="5" y="4" width="14" height="14" rx="3"/><path d="M5 11.500h14M8 18v2.500M16 18v2.500M8.500 14.800v.1M15.500 14.800v.1"/>'),
  subway: line('<path d="M6 9a5 5 0 0 1 5-5h2a5 5 0 0 1 5 5v6a3 3 0 0 1-3 3H9a3 3 0 0 1-3-3zM6 11.500h12M9 18l-2 3M15 18l2 3M9.500 14.800v.1M14.500 14.800v.1"/>'),
  /** 노선 위를 달리는 버스 */
  busMark: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="#fff" d="M7.500 3h9A3.500 3.500 0 0 1 20 6.500v8a3.500 3.500 0 0 1-2 3.200V20a1 1 0 0 1-1 1h-.500a1 1 0 0 1-1-1v-2h-7v2a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1v-2.300a3.500 3.500 0 0 1-2-3.200v-8A3.500 3.500 0 0 1 7.500 3z"/><rect x="6.500" y="6" width="11" height="5" rx="1" fill="#1d5fd6"/><circle cx="8.500" cy="14.500" r="1.300" fill="#1d5fd6"/><circle cx="15.500" cy="14.500" r="1.300" fill="#1d5fd6"/></svg>',
};

export function icon(name) {
  const box = document.createElement("template");
  box.innerHTML = ICONS[name];
  return box.content.firstChild;
}
