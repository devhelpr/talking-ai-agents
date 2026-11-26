import type { JSX } from 'preact';

const paths = {
  plus: 'M12 5v14M5 12h14',
  chat: 'M20 11.5a7.5 7.5 0 0 1-7.5 7.5H5l1.5-3A7.5 7.5 0 1 1 20 11.5Z',
  dialogues: 'M14 15H6l-3 3V8a4 4 0 0 1 4-4h7a4 4 0 0 1 4 4v3a4 4 0 0 1-4 4ZM20 9a3 3 0 0 1 2 3v9l-3-3h-6',
  panels: 'M3 5h18v14H3zM15 5v14',
  play: 'm9 5 11 7-11 7z',
  pause: 'M9 5v14M15 5v14',
  arrow: 'M5 12h14m-6-6 6 6-6 6',
  swap: 'M5 8h14m-4-4 4 4-4 4M19 16H5m4-4-4 4 4 4',
  chevron: 'm9 6 6 6-6 6',
  down: 'm6 9 6 6 6-6',
  edit: 'm15 5 4 4M5 19l4-.8L20 7.3 16.7 4 5.8 15z',
  terminal: 'M3 5h18v14H3zM7 9l3 3-3 3m6 0h4',
  code: 'm9 7-5 5 5 5m6-10 5 5-5 5m-2-13-2 16',
  sparkle: 'M12 2v20M2 12h20M5 5l14 14M19 5 5 19',
  info: 'M12 11v5m0-8h.01M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0Z',
  sliders: 'M4 7h16M4 17h16M8 4v6m8 4v6',
  close: 'm6 6 12 12M6 18 18 6',
  check: 'm5 12 4 4L19 6',
  bookmark: 'M6 4h12v16l-6-4-6 4z',
  quote: 'M4 11h5v6H3v-5a5 5 0 0 1 5-5m8 4h5v6h-6v-5a5 5 0 0 1 5-5',
  user: 'M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM4 21v-2a5 5 0 0 1 5-5h6a5 5 0 0 1 5 5v2',
  document: 'M5 3h10l4 4v14H5zM14 3v5h5M8 12h8M8 16h8',
  copy: 'M8 8h12v12H8zM16 4H4v12',
  search: 'M16 16l4 4M18 11a7 7 0 1 1-14 0 7 7 0 0 1 14 0Z',
};

export function Icon({ name, size = 18, ...props }: { name: keyof typeof paths; size?: number } & JSX.SVGAttributes<SVGSVGElement>) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill={name === 'play' ? 'currentColor' : 'none'}
    stroke="currentColor" stroke-width={name === 'sparkle' ? '1.6' : '1.75'}
    stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" {...props}>
    <path d={paths[name]} />
  </svg>;
}
