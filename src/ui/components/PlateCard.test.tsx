import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { describe, expect, it } from 'vitest';
import React from 'react';
import { PlateCard } from './PlateCard';

describe('PlateCard component', () => {
  it('renders children and footer with accessible attributes', () => {
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(
        <PlateCard
          footer={<button type="button">✦ 01:26:41 — 跳到这里</button>}
        >
          <blockquote>“Post-training is where it takes on a personality.”</blockquote>
          <p>后训练才是它长出人格的地方。</p>
        </PlateCard>
      );
    });

    const card = renderer.root.findByProps({ 'data-testid': 'plate-card' });
    expect(card).toBeDefined();

    // Four corner spans have aria-hidden="true"
    const corners = card.findAll((n) => n.type === 'span' && n.props['aria-hidden'] === 'true');
    expect(corners).toHaveLength(4);

    // No decorative label
    expect(renderer.root.findAllByProps({ 'data-testid': 'plate-card-label' })).toHaveLength(0);

    // Children rendered
    const content = renderer.root.findByProps({ 'data-testid': 'plate-card-content' });
    expect(content).toBeDefined();

    // Footer rendered
    const footer = renderer.root.findByProps({ 'data-testid': 'plate-card-footer' });
    expect(footer).toBeDefined();
    const jumpBtn = footer.findByType('button');
    expect(jumpBtn.children).toContain('✦ 01:26:41 — 跳到这里');
  });

  it('supports custom testId and optional footer', () => {
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(
        <PlateCard testId="custom-plate">
          <div>纯正文内容</div>
        </PlateCard>
      );
    });

    const card = renderer.root.findByProps({ 'data-testid': 'custom-plate' });
    expect(card).toBeDefined();
    expect(renderer.root.findAllByProps({ 'data-testid': 'custom-plate-label' })).toHaveLength(0);
    expect(renderer.root.findAllByProps({ 'data-testid': 'custom-plate-footer' })).toHaveLength(0);
  });
});
