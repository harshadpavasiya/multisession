// Colour labels for accounts. Shared by the background worker and the popup.
// Each colour has a matching emoji so it can also be shown in tab titles and menus.
self.MS_PALETTE = [
  { id: 'blue', name: 'Blue', hex: '#2563eb', emoji: '🔵' },
  { id: 'green', name: 'Green', hex: '#16a34a', emoji: '🟢' },
  { id: 'red', name: 'Red', hex: '#dc2626', emoji: '🔴' },
  { id: 'orange', name: 'Orange', hex: '#ea580c', emoji: '🟠' },
  { id: 'yellow', name: 'Yellow', hex: '#ca8a04', emoji: '🟡' },
  { id: 'purple', name: 'Purple', hex: '#7c3aed', emoji: '🟣' },
  { id: 'brown', name: 'Brown', hex: '#92400e', emoji: '🟤' },
  { id: 'black', name: 'Black', hex: '#1f2937', emoji: '⚫' }
];

self.msColor = (id) => self.MS_PALETTE.find((c) => c.id === id) || null;
