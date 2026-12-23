// HydroGrid mark: the closed water–energy loop. A water arc (blue, falling through the turbines) and an energy arc
// (amber, lifting water back with the pumps) chase each other round one ring; the centre node is the grid bus.
export function LogoMark({ size = 36, spin = false }: { size?: number; spin?: boolean }) {
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" role="img" aria-label="HydroGrid AI">
      <rect x="1" y="1" width="46" height="46" rx="12" fill="#14161b" stroke="#2c313a" />
      <g className={spin ? 'hg-logo-spin' : undefined} style={{ transformOrigin: '24px 24px' }}>
        <path d="M24 9 A15 15 0 0 1 39 24" fill="none" stroke="#38bdf8" strokeWidth="4" strokeLinecap="round" />
        <path d="M39 24 A15 15 0 0 1 24 39" fill="none" stroke="#38bdf8" strokeWidth="4" strokeLinecap="round" opacity="0.55" />
        <path d="M24 39 A15 15 0 0 1 9 24" fill="none" stroke="#fbbf24" strokeWidth="4" strokeLinecap="round" />
        <path d="M9 24 A15 15 0 0 1 24 9" fill="none" stroke="#fbbf24" strokeWidth="4" strokeLinecap="round" opacity="0.55" />
        <path d="M36.5 18.5 L39.6 24.6 L33.2 23.4 Z" fill="#38bdf8" />
        <path d="M11.5 29.5 L8.4 23.4 L14.8 24.6 Z" fill="#fbbf24" />
      </g>
      <circle cx="24" cy="24" r="4.2" fill="#8ea2ff" />
      <path d="M24 13.5 V19.8 M24 28.2 V34.5 M13.5 24 H19.8 M28.2 24 H34.5" stroke="#8ea2ff" strokeWidth="1.4" opacity="0.7" />
    </svg>
  );
}
