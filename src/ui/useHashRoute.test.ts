import { act, create } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { parseHash, routeToHash, useHashRoute, type Route } from './useHashRoute';

interface HistoryEntry {
  state: unknown;
  title: string;
  url: string;
}

class FakeBrowserHistory {
  private stack: HistoryEntry[] = [];
  private index = -1;
  private listeners: Record<string, ((event?: unknown) => void)[]> = {};
  public location: { hash: string; href: string };

  constructor(initialUrl: string) {
    const u = new URL(initialUrl);
    this.location = {
      href: initialUrl,
      hash: u.hash,
    };
    this.stack = [{ state: null, title: '', url: initialUrl }];
    this.index = 0;
  }

  get length() {
    return this.stack.length;
  }

  get currentIndex() {
    return this.index;
  }

  addEventListener(event: string, cb: () => void) {
    if (!this.listeners[event]) this.listeners[event] = [];
    this.listeners[event]!.push(cb);
  }

  removeEventListener(event: string, cb: () => void) {
    if (this.listeners[event]) {
      this.listeners[event] = this.listeners[event]!.filter((l) => l !== cb);
    }
  }

  private trigger(event: string) {
    for (const listener of this.listeners[event] || []) {
      listener();
    }
  }

  pushState(state: unknown, title: string, url: string) {
    this.stack = this.stack.slice(0, this.index + 1);
    this.stack.push({ state, title, url });
    this.index = this.stack.length - 1;
    this.updateLocation(url);
  }

  replaceState(state: unknown, title: string, url: string) {
    if (this.index >= 0 && this.index < this.stack.length) {
      this.stack[this.index] = { state, title, url };
    } else {
      this.stack.push({ state, title, url });
      this.index = this.stack.length - 1;
    }
    this.updateLocation(url);
  }

  back() {
    if (this.index > 0) {
      this.index--;
      const entry = this.stack[this.index]!;
      this.updateLocation(entry.url);
      this.trigger('popstate');
      this.trigger('hashchange');
    }
  }

  forward() {
    if (this.index < this.stack.length - 1) {
      this.index++;
      const entry = this.stack[this.index]!;
      this.updateLocation(entry.url);
      this.trigger('popstate');
      this.trigger('hashchange');
    }
  }

  private updateLocation(urlStr: string) {
    const u = new URL(urlStr);
    this.location.href = urlStr;
    this.location.hash = u.hash;
  }
}

describe('useHashRoute unit and hook tests', () => {
  describe('parseHash contract', () => {
    it('parses empty, null, or hash root as home', () => {
      expect(parseHash('')).toEqual({ type: 'home' });
      expect(parseHash(null)).toEqual({ type: 'home' });
      expect(parseHash('#')).toEqual({ type: 'home' });
      expect(parseHash('##')).toEqual({ type: 'home' });
      expect(parseHash('#/')).toEqual({ type: 'home' });
      expect(parseHash('##/')).toEqual({ type: 'home' });
      expect(parseHash('/')).toEqual({ type: 'home' });
      expect(parseHash('#unknown-path')).toEqual({ type: 'home' });
    });

    it('parses project route #/p/{id} and ignores accidental double #', () => {
      expect(parseHash('#/p/proj-123')).toEqual({ type: 'project', id: 'proj-123' });
      expect(parseHash('##/p/proj-123')).toEqual({ type: 'project', id: 'proj-123' });
      expect(parseHash('#/p/hello%20world')).toEqual({ type: 'project', id: 'hello world' });
      expect(parseHash('#/p/%E6%B5%8B%E8%AF%95%E9%A1%B9%E7%9B%AE')).toEqual({
        type: 'project',
        id: '测试项目',
      });
      // Malformed: empty id
      expect(parseHash('#/p/')).toEqual({ type: 'home' });
      expect(parseHash('#/p')).toEqual({ type: 'home' });
    });

    it('parses source reading route #/p/{id}/s/{sourceId}', () => {
      expect(parseHash('#/p/proj-1/s/src-2')).toEqual({
        type: 'source',
        projectId: 'proj-1',
        sourceId: 'src-2',
      });
      expect(parseHash('#/p/%E9%A1%B9%E7%9B%AE/s/%E8%A7%86%E9%A2%91')).toEqual({
        type: 'source',
        projectId: '项目',
        sourceId: '视频',
      });
      // Malformed: missing sourceId
      expect(parseHash('#/p/proj-1/s/')).toEqual({ type: 'home' });
      expect(parseHash('#/p/proj-1/s')).toEqual({ type: 'home' });
    });

    it('parses conversation route #/c/{id}', () => {
      expect(parseHash('#/c/conv-999')).toEqual({ type: 'conversation', id: 'conv-999' });
      // Malformed: empty id
      expect(parseHash('#/c/')).toEqual({ type: 'home' });
      expect(parseHash('#/c')).toEqual({ type: 'home' });
    });

    it('parses search route #/search?q={query}', () => {
      expect(parseHash('#/search?q=react%20tutorial')).toEqual({
        type: 'search',
        query: 'react tutorial',
      });
      expect(parseHash('#/search?q=%E6%9E%B6%E6%9E%84')).toEqual({
        type: 'search',
        query: '架构',
      });
      expect(parseHash('#/search?q=')).toEqual({ type: 'search', query: '' });
      expect(parseHash('#/search')).toEqual({ type: 'search', query: '' });
    });

    it('handles malformed percent-encoding safely without throwing', () => {
      // Invalid percent sequences that throw URIError in decodeURIComponent
      expect(parseHash('#/p/%E0%A4%A')).toEqual({ type: 'home' });
      expect(parseHash('#/c/%FF')).toEqual({ type: 'home' });
      expect(parseHash('#/p/valid/s/%E0%A4%A')).toEqual({ type: 'home' });
    });
  });

  describe('routeToHash contract', () => {
    it('serializes routes accurately', () => {
      expect(routeToHash({ type: 'home' })).toBe('#/');
      expect(routeToHash({ type: 'project', id: 'p1' })).toBe('#/p/p1');
      expect(routeToHash({ type: 'project', id: '测试 项目' })).toBe(
        '#/p/%E6%B5%8B%E8%AF%95%20%E9%A1%B9%E7%9B%AE'
      );
      expect(routeToHash({ type: 'source', projectId: 'p1', sourceId: 's1' })).toBe(
        '#/p/p1/s/s1'
      );
      expect(routeToHash({ type: 'conversation', id: 'c1' })).toBe('#/c/c1');
      expect(routeToHash({ type: 'search', query: 'agent' })).toBe('#/search?q=agent');
      expect(routeToHash({ type: 'search', query: '' })).toBe('#/search');
    });
  });

  describe('useHashRoute hook with browser history simulation', () => {
    let fakeBrowser: FakeBrowserHistory;

    beforeEach(() => {
      fakeBrowser = new FakeBrowserHistory('http://localhost/workspace.html#/');

      vi.stubGlobal('window', {
        location: fakeBrowser.location,
        history: {
          get length() {
            return fakeBrowser.length;
          },
          pushState: fakeBrowser.pushState.bind(fakeBrowser),
          replaceState: fakeBrowser.replaceState.bind(fakeBrowser),
          back: fakeBrowser.back.bind(fakeBrowser),
          forward: fakeBrowser.forward.bind(fakeBrowser),
        },
        addEventListener: fakeBrowser.addEventListener.bind(fakeBrowser),
        removeEventListener: fakeBrowser.removeEventListener.bind(fakeBrowser),
      });
    });

    function TestRouteConsumer({
      onHook,
    }: {
      onHook: (hook: ReturnType<typeof useHashRoute>) => void;
    }) {
      const hook = useHashRoute();
      onHook(hook);
      return null;
    }

    it('initializes from current location.hash', () => {
      let currentHook!: ReturnType<typeof useHashRoute>;
      act(() => {
        create(React.createElement(TestRouteConsumer, { onHook: (h) => (currentHook = h) }));
      });

      expect(currentHook.route).toEqual({ type: 'home' });
    });

    it('navigates sequentially, recovers routes on history.back(), and replace does not add history entries', () => {
      let currentHook!: ReturnType<typeof useHashRoute>;
      act(() => {
        create(React.createElement(TestRouteConsumer, { onHook: (h) => (currentHook = h) }));
      });

      expect(fakeBrowser.length).toBe(1);
      expect(currentHook.route).toEqual({ type: 'home' });

      // Step 1: Normal navigate -> project p1 (adds history entry)
      act(() => {
        currentHook.navigate({ type: 'project', id: 'proj-1' });
      });
      expect(fakeBrowser.length).toBe(2);
      expect(fakeBrowser.location.hash).toBe('#/p/proj-1');
      expect(fakeBrowser.location.hash.startsWith('##')).toBe(false);
      expect(currentHook.route).toEqual({ type: 'project', id: 'proj-1' });

      // Step 2: Normal navigate -> conversation conv-2 (adds history entry)
      act(() => {
        currentHook.navigate({ type: 'conversation', id: 'conv-2' });
      });
      expect(fakeBrowser.length).toBe(3);
      expect(fakeBrowser.location.hash).toBe('#/c/conv-2');
      expect(fakeBrowser.location.hash.startsWith('##')).toBe(false);
      expect(currentHook.route).toEqual({ type: 'conversation', id: 'conv-2' });

      // Step 3: Replace navigate -> search 'vsub' (replaces current entry, length stays 3)
      act(() => {
        currentHook.navigate({ type: 'search', query: 'vsub' }, { replace: true });
      });
      expect(fakeBrowser.length).toBe(3); // Entry count unchanged!
      expect(fakeBrowser.location.hash).toBe('#/search?q=vsub');
      expect(fakeBrowser.location.hash.startsWith('##')).toBe(false);
      expect(currentHook.route).toEqual({ type: 'search', query: 'vsub' });

      // Step 4: Browser history back() -> route recovers to project proj-1
      act(() => {
        fakeBrowser.back();
      });
      expect(fakeBrowser.location.hash).toBe('#/p/proj-1');
      expect(currentHook.route).toEqual({ type: 'project', id: 'proj-1' });

      // Step 5: Browser history back() -> route recovers to home
      act(() => {
        fakeBrowser.back();
      });
      expect(fakeBrowser.location.hash).toBe('#/');
      expect(currentHook.route).toEqual({ type: 'home' });

      // Step 6: Browser history forward() -> forward back to project proj-1
      act(() => {
        fakeBrowser.forward();
      });
      expect(fakeBrowser.location.hash).toBe('#/p/proj-1');
      expect(currentHook.route).toEqual({ type: 'project', id: 'proj-1' });
    });

    it('guarantees no double "#" is written to hash on navigation', () => {
      let currentHook!: ReturnType<typeof useHashRoute>;
      act(() => {
        create(React.createElement(TestRouteConsumer, { onHook: (h) => (currentHook = h) }));
      });

      act(() => {
        currentHook.navigate({ type: 'source', projectId: 'p1', sourceId: 's1' });
      });

      expect(fakeBrowser.location.hash).toBe('#/p/p1/s/s1');
      expect(fakeBrowser.location.hash.includes('##')).toBe(false);

      act(() => {
        currentHook.navigate({ type: 'home' }, { replace: true });
      });

      expect(fakeBrowser.location.hash).toBe('#/');
      expect(fakeBrowser.location.hash.includes('##')).toBe(false);
    });

    it('falls back to home when location.hash changes to empty or malformed route', () => {
      let currentHook!: ReturnType<typeof useHashRoute>;
      act(() => {
        create(React.createElement(TestRouteConsumer, { onHook: (h) => (currentHook = h) }));
      });

      act(() => {
        fakeBrowser.pushState(null, '', 'http://localhost/workspace.html#');
        fakeBrowser.back();
      });

      expect(currentHook.route).toEqual({ type: 'home' });
    });

    it('does not append redundant history entry when navigating to same route', () => {
      let currentHook!: ReturnType<typeof useHashRoute>;
      act(() => {
        create(React.createElement(TestRouteConsumer, { onHook: (h) => (currentHook = h) }));
      });

      expect(fakeBrowser.length).toBe(1);

      // Navigate to project p-1 -> length becomes 2
      act(() => {
        currentHook.navigate({ type: 'project', id: 'p-1' });
      });
      expect(fakeBrowser.length).toBe(2);
      expect(currentHook.route).toEqual({ type: 'project', id: 'p-1' });

      // Navigate to project p-1 again -> length remains 2
      act(() => {
        currentHook.navigate({ type: 'project', id: 'p-1' });
      });
      expect(fakeBrowser.length).toBe(2);
      expect(currentHook.route).toEqual({ type: 'project', id: 'p-1' });

      // Navigate to conversation c-1 -> length becomes 3
      act(() => {
        currentHook.navigate({ type: 'conversation', id: 'c-1' });
      });
      expect(fakeBrowser.length).toBe(3);

      // Navigate to conversation c-1 again -> length remains 3
      act(() => {
        currentHook.navigate({ type: 'conversation', id: 'c-1' });
      });
      expect(fakeBrowser.length).toBe(3);
    });
  });
});
