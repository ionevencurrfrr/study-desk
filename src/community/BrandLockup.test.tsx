import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { BrandLockup } from './BrandLockup';
import { BrandProvider, BRAND_PRESETS, DEFAULT_BRAND } from '../brand/brand';

afterEach(cleanup);

describe('BrandLockup', () => {
  it('pairs the configured badge with the split ClassAmigo wordmark', () => {
    const { container } = render(<BrandLockup variant="hero" />);
    const badge = screen.getByRole('img', { name: DEFAULT_BRAND.badge.alt });
    expect(badge.getAttribute('src')).toBe(DEFAULT_BRAND.badge.src);
    expect(container.querySelector('.brand-lockup-wordmark')?.textContent).toBe('ClassAmigo');
    expect(screen.getByText('Class').className).toContain('brand-lockup-word--cream');
    expect(screen.getByText('Amigo').className).toContain('brand-lockup-word--gold');
  });

  it('uses the configured slogan as the front-page heading and the supporting line', () => {
    render(<BrandLockup variant="hero" sloganAs="h1" showSupporting />);
    expect(screen.getByRole('heading', { name: `${DEFAULT_BRAND.slogan.lead} ${DEFAULT_BRAND.slogan.accent}` })).toBeTruthy();
    expect(screen.getByText(DEFAULT_BRAND.supporting)).toBeTruthy();
  });

  it('white-labels: River Dell slogan and badge come from config, not code', () => {
    render(<BrandProvider brand={BRAND_PRESETS['river-dell']}><BrandLockup variant="hero" sloganAs="h1" showSupporting /></BrandProvider>);
    expect(screen.getByRole('heading', { name: 'River Dell. Learning together.' })).toBeTruthy();
    expect(screen.getByText('Think clearly. Communicate respectfully. Learn with confidence.')).toBeTruthy();
    expect(screen.getByRole('img', { name: 'River Dell High School Hawks Fly Higher badge' })).toBeTruthy();
  });

  it('neutral brand mentions no school', () => {
    const { container } = render(<BrandProvider brand={BRAND_PRESETS.classamigo}><BrandLockup variant="hero" sloganAs="h1" showSupporting /></BrandProvider>);
    expect(container.textContent).not.toMatch(/River Dell/);
    expect(screen.getByRole('heading', { name: 'Your class. Your amigos.' })).toBeTruthy();
  });

  it('can render inside the shell brand button without block-level markup or nested headings', () => {
    const { container } = render(
      <button type="button">
        <BrandLockup as="span" variant="sidebar" showSlogan={false} />
      </button>
    );
    expect(container.querySelector('button div')).toBeNull();
    expect(container.querySelector('button h1, button h2, button p')).toBeNull();
    expect(container.querySelector('.brand-lockup-wordmark')?.textContent).toBe('ClassAmigo');
  });
});
