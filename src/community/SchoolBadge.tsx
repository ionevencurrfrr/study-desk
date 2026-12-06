export type SchoolBadgeSize = 'hero' | 'sidebar' | 'topbar';

/**
 * The full school-spirit badge: cream ring, black top/bottom lettering and the
 * existing River Dell hawk. The SVG is a clean standalone recreation; it does
 * not use the supplied pass photograph or its personal fields.
 */
export function SchoolBadge({
  size = 'sidebar',
  className = ''
}: {
  size?: SchoolBadgeSize;
  className?: string;
}) {
  return (
    <img
      className={`school-badge school-badge--${size} ${className}`.trim()}
      src="/brand/river-dell-badge.svg"
      alt="River Dell High School Hawks Fly Higher badge"
      width={200}
      height={200}
      decoding="async"
    />
  );
}
