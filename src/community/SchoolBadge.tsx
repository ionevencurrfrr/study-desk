import {useBrand} from '../brand/brand';

export type SchoolBadgeSize = 'hero' | 'sidebar' | 'topbar';

/**
 * The configured brand badge: the neutral ClassAmigo mark by default, or a
 * school's badge (e.g. the River Dell Hawks badge) when that brand is
 * configured. Always a local /brand/ asset; never a remote image.
 */
export function SchoolBadge({
  size = 'sidebar',
  className = ''
}: {
  size?: SchoolBadgeSize;
  className?: string;
}) {
  const brand = useBrand();
  return (
    <img
      className={`school-badge school-badge--${size} ${className}`.trim()}
      src={brand.badge.src}
      alt={brand.badge.alt}
      width={200}
      height={200}
      decoding="async"
    />
  );
}
