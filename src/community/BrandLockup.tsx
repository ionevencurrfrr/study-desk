import { SchoolBadge } from './SchoolBadge';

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

const SUPPORTING = 'Think clearly. Communicate respectfully. Learn with confidence.';

/**
 * The school-spirit lockup: the full circular River Dell badge beside the
 * StuddyBuddy wordmark, with "Studdy" in cream and "Buddy" in warm gold.
 * Display lettering only; body copy and controls stay in the plain UI font.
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
  const content = (
    <>
      <span className="brand-lockup-mark">
        <SchoolBadge size={variant === 'hero' ? 'hero' : 'sidebar'} />
      </span>
      <span className="brand-lockup-copy">
        {eyebrow ? <span className="brand-lockup-eyebrow">{eyebrow}</span> : null}
        <span className="brand-lockup-wordmark"><span className="brand-lockup-word--cream">Studdy</span><span className="brand-lockup-word--gold">Buddy</span></span>
        {showSlogan ? (
          sloganAs === 'h1' ? (
            <h1 className="brand-lockup-slogan">River Dell. <span>Learning together.</span></h1>
          ) : (
            <span className="brand-lockup-slogan">River Dell. <span>Learning together.</span></span>
          )
        ) : null}
        {showSupporting ? <span className="brand-lockup-support">{SUPPORTING}</span> : null}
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
