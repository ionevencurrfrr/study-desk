import { SchoolBadge } from './SchoolBadge';
import { useBrand } from '../brand/brand';

export interface BrandLockupProps {
  /** `hero` is the front-page lockup; `sidebar` is the compact app-shell version. */
  variant?: 'hero' | 'sidebar';
  /** Use `span` when the lockup sits inside a button or other phrasing context. */
  as?: 'div' | 'span';
  className?: string;
  /** Small context line above the wordmark. */
  eyebrow?: string;
  showSlogan?: boolean;
  /** The slogan is the front-page h1, but must stay a span inside the shell button. */
  sloganAs?: 'h1' | 'span';
  showSupporting?: boolean;
}

/**
 * The brand lockup: the configured badge beside the split ClassAmigo wordmark
 * ("Class" in the light tone, "Amigo" in the accent), with the configured
 * slogan. Display lettering only; body copy and controls stay plain.
 */
export function BrandLockup({
  variant = 'hero',
  as = 'div',
  className = '',
  eyebrow,
  showSlogan = true,
  sloganAs = 'span',
  showSupporting = false
}: BrandLockupProps) {
  const brand = useBrand();
  const [first, second] = brand.wordmark;
  const slogan = <>{brand.slogan.lead} <span>{brand.slogan.accent}</span></>;
  const content = (
    <>
      <span className="brand-lockup-mark">
        <SchoolBadge size={variant === 'hero' ? 'hero' : 'sidebar'} />
      </span>
      <span className="brand-lockup-copy">
        {eyebrow ? <span className="brand-lockup-eyebrow">{eyebrow}</span> : null}
        <span className="brand-lockup-wordmark"><span className="brand-lockup-word--cream">{first}</span><span className="brand-lockup-word--gold">{second}</span></span>
        {showSlogan ? (
          sloganAs === 'h1' ? (
            <h1 className="brand-lockup-slogan">{slogan}</h1>
          ) : (
            <span className="brand-lockup-slogan">{slogan}</span>
          )
        ) : null}
        {showSupporting ? <span className="brand-lockup-support">{brand.supporting}</span> : null}
      </span>
    </>
  );

  const classes = ['brand-lockup', `brand-lockup--${variant}`, className].filter(Boolean).join(' ');

  if (as === 'span') {
    return (
      <span className={classes}>
        {content}
      </span>
    );
  }

  return (
    <div className={classes}>
      {content}
    </div>
  );
}
