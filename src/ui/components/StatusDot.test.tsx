import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { describe, expect, it } from 'vitest';
import React from 'react';
import { StatusDot } from './StatusDot';

describe('StatusDot', () => {
  it('renders indexed state with filled dot, role="img", aria-label, and title when showLabel is false', () => {
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(<StatusDot status="indexed" />);
    });

    const dot = renderer.root.findByProps({ 'data-testid': 'status-dot' });
    expect(dot.props.role).toBe('img');
    expect(dot.props['aria-label']).toBe('已索引');
    expect(dot.props.title).toBe('已索引');
    const icon = renderer.root.findByProps({ 'data-testid': 'status-dot-icon' });
    expect(icon.props['data-shape']).toBe('filled');
    expect(icon.props.className).toContain('bg-emerald-500');
  });

  it('renders indexing state with spinning half dot', () => {
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(<StatusDot status="indexing" />);
    });

    const dot = renderer.root.findByProps({ 'data-testid': 'status-dot' });
    expect(dot.props.role).toBe('img');
    expect(dot.props['aria-label']).toBe('索引中');
    expect(dot.props.title).toBe('索引中');
    const icon = renderer.root.findByProps({ 'data-testid': 'status-dot-icon' });
    expect(icon.props['data-shape']).toBe('half');
    expect(icon.props.className).toContain('animate-spin');
  });

  it('renders unready state with outline dot', () => {
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(<StatusDot status="unready" />);
    });

    const dot = renderer.root.findByProps({ 'data-testid': 'status-dot' });
    expect(dot.props.role).toBe('img');
    expect(dot.props['aria-label']).toBe('未就绪');
    const icon = renderer.root.findByProps({ 'data-testid': 'status-dot-icon' });
    expect(icon.props['data-shape']).toBe('outline');
  });

  it('renders label text without redundant role or aria-label when showLabel is true', () => {
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(<StatusDot status="ready" showLabel />);
    });

    const dot = renderer.root.findByProps({ 'data-testid': 'status-dot' });
    expect(dot.props.role).toBeUndefined();
    expect(dot.props['aria-label']).toBeUndefined();
    expect(dot.props.title).toBe('已索引');

    const label = renderer.root.findByProps({ 'data-testid': 'status-dot-label' });
    expect(label).toBeDefined();
    expect(label.children).toContain('已索引');
  });

  it('supports custom label and sizes', () => {
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(
        <StatusDot status="unready" label="等待解析" size="lg" showLabel />
      );
    });

    const dot = renderer.root.findByProps({ 'data-testid': 'status-dot' });
    expect(dot.props.role).toBeUndefined();
    expect(dot.props['aria-label']).toBeUndefined();
    expect(dot.props.title).toBe('等待解析');
    const label = renderer.root.findByProps({ 'data-testid': 'status-dot-label' });
    expect(label.children).toContain('等待解析');
    const icon = renderer.root.findByProps({ 'data-testid': 'status-dot-icon' });
    expect(icon.props.className).toContain('h-3.5 w-3.5');
  });
});
