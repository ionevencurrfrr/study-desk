import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { BrandLockup } from './BrandLockup';

afterEach(cleanup);

describe('BrandLockup', () => {
  it('pairs the full circular River Dell badge with the split cream/gold StuddyBuddy wordmark', () => {
    const { container } = render(<BrandLockup variant="hero" />);

    const badge = screen.getByRole('img', {
      name: 'River Dell High School Hawks Fly Higher badge'
    });
    expect(badge.getAttribute('src')).toBe('/brand/river-dell-badge.svg');
    expect(badge.getAttribute('width')).toBe('200');
    expect(badge.getAttribute('height')).toBe('200');

    const wordmark = container.querySelector('.brand-lockup-wordmark');
    expect(wordmark?.textContent).toBe('StuddyBuddy');
    expect(screen.getByText('Studdy').className).toContain('brand-lockup-word--cream');
    expect(screen.getByText('Buddy').className).toContain('brand-lockup-word--gold');
  });

  it('uses the approved slogan as the front-page heading and optionally shows the supporting line', () => {
    render(<BrandLockup variant="hero" sloganAs="h1" showSupporting />);

    expect(screen.getByRole('heading', { name: 'River Dell. Learning together.' })).toBeTruthy();
    expect(screen.getByText('Think clearly. Communicate respectfully. Learn with confidence.')).toBeTruthy();
  });

  it('can render inside the shell brand button without block-level markup or nested headings', () => {
    const { container } = render(
      <button type="button">
        <BrandLockup as="span" variant="sidebar" showSlogan={false} />
      </button>
    );

    expect(container.querySelector('button div')).toBeNull();
    expect(container.querySelector('button h1, button h2, button p')).toBeNull();
    expect(container.querySelector('.brand-lockup-wordmark')?.textContent).toBe('StuddyBuddy');
  });
});
