const paths = {
  brand: '<path d="m5 5 14 0 0 14-14 0zM5 9h14M8 5l3 4m3-4 3 4m-6 3 4 2.5-4 2.5z"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/>',
  chevrons: '<path d="m9 9 3-3 3 3m-6 6 3 3 3-3"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  play: '<path d="m8 5 12 7-12 7z"/>',
  pause: '<path d="M9 5H6v14h3zm9 0h-3v14h3z"/>',
  export: '<path d="M12 15V3m-4 4 4-4 4 4M4 13v6a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-6"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M3 13v-2l2-1 1-2V6l2-1 2 1h4l2-1 2 1v2l1 2 2 1v2l-2 1-1 2v2l-2 1-2-1h-4l-2 1-2-1v-2l-1-2z"/>',
  workflow: '<rect x="3" y="3" width="6" height="6" rx="1"/><rect x="15" y="15" width="6" height="6" rx="1"/><path d="M6 9v6a3 3 0 0 0 3 3h6m3-3V9a3 3 0 0 0-3-3h-3"/>',
  activity: '<path d="M3 13h4l2-6 4 10 2-5h6"/>',
  tune: '<path d="M4 7h9m5 0h2M4 17h2m5 0h9"/><circle cx="15" cy="7" r="2"/><circle cx="8" cy="17" r="2"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9a2.5 2.5 0 1 1 4 2l-1.5 1v1m0 3v.1"/>',
  close: '<path d="m6 6 12 12M6 18 18 6"/>',
  text: '<path d="M6 3h8l4 4v14H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Zm8 0v5h4M8 12h6m-6 4h6"/>',
  image: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8" cy="9" r="1.5"/><path d="m4 17 5-5 4 4 2-2 5 5"/>',
  video: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m10 9 5 3-5 3z"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  reload: '<path d="M19 8a8 8 0 1 0 1 7m-1-12v5h-5"/>',
  arrow: '<path d="M5 12h14m-5-5 5 5-5 5"/>',
  upload: '<path d="M12 15V4m-4 4 4-4 4 4M4 15v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4"/>',
  download: '<path d="M12 4v11m-4-4 4 4 4-4M4 16v4h16v-4"/>',
  panels: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M9 5v14"/>',
  chevron: '<path d="m9 6 6 6-6 6"/>',
};

export function icon(name) {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name] || ''}</svg>`;
}
