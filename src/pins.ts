import type * as maplibregl from 'maplibre-gl';

/** Pin colours by state. Needs photo is loud on purpose, has photo is calm. */
export const COLORS = { missing: '#ff5a36', partial: '#f5a623', done: '#2e9e62' } as const;
export type PinState = keyof typeof COLORS;

const W = 40, H = 52, RATIO = 2;

/** One map pin (teardrop with a white outline and soft shadow) with a camera or check mark inside. */
function drawPin(color: string, glyph: 'camera' | 'check'): ImageData {
  const c = document.createElement('canvas');
  c.width = W * RATIO; c.height = H * RATIO;
  const g = c.getContext('2d')!;
  g.scale(RATIO, RATIO);
  const shape = () => {
    g.beginPath(); g.arc(20, 20, 17, 0, Math.PI * 2); g.fill();
    g.beginPath(); g.moveTo(20, 50); g.lineTo(7.5, 31); g.lineTo(32.5, 31); g.closePath(); g.fill();
  };
  g.shadowColor = 'rgba(0,0,0,.35)'; g.shadowBlur = 4; g.shadowOffsetY = 2;
  g.fillStyle = '#fff'; g.strokeStyle = '#fff'; g.lineWidth = 6; g.lineJoin = 'round';
  shape();                                   // white outline: the same shape, fattened
  g.beginPath(); g.arc(20, 20, 17, 0, Math.PI * 2); g.stroke();
  g.shadowColor = 'transparent';
  g.fillStyle = color; shape();

  g.fillStyle = '#fff'; g.strokeStyle = '#fff'; g.lineCap = 'round'; g.lineJoin = 'round';
  if (glyph === 'camera') {
    g.beginPath(); g.roundRect(11, 14.5, 18, 12.5, 2.5); g.fill();
    g.beginPath(); g.roundRect(16, 11.5, 8, 4, 1.5); g.fill();
    g.fillStyle = color; g.beginPath(); g.arc(20, 20.7, 4, 0, Math.PI * 2); g.fill();
    g.fillStyle = '#fff'; g.beginPath(); g.arc(20, 20.7, 1.8, 0, Math.PI * 2); g.fill();
  } else {
    g.lineWidth = 4.2;
    g.beginPath(); g.moveTo(12.5, 20.5); g.lineTo(18, 26); g.lineTo(28, 14.5); g.stroke();
  }
  return g.getImageData(0, 0, W * RATIO, H * RATIO);
}

/** Registers pin-missing, pin-partial and pin-done on the map style. */
export function addPinImages(map: maplibregl.Map) {
  const put = (name: string, color: string, glyph: 'camera' | 'check') => {
    if (!map.hasImage(name)) map.addImage(name, drawPin(color, glyph), { pixelRatio: RATIO });
  };
  put('pin-missing', COLORS.missing, 'camera');
  put('pin-partial', COLORS.partial, 'camera');
  put('pin-done', COLORS.done, 'check');
}
