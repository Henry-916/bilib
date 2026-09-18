import { useState, useEffect, useCallback, useRef } from 'react';

export type Route =
  | { type: 'home' }
  | { type: 'project'; id: string }
  | { type: 'source'; projectId: string; sourceId: string }
  | { type: 'conversation'; id: string }
  | { type: 'search'; query: string };

function safeDecode(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

/**
 * Parses a hash string into a typed Route.
 * Invalid or unknown routes safely fallback to { type: 'home' }.
 */
export function parseHash(hash?: string | null): Route {
  if (!hash) return { type: 'home' };

  // Remove leading '#' (handle single or multiple '#' safely)
  const raw = hash.replace(/^#+/, '');
  if (!raw || raw === '/' || raw === '') {
    return { type: 'home' };
  }

  // 1. Reading mode: #/p/{id}/s/{sourceId}
  const sourceMatch = raw.match(/^\/p\/([^/?#]+)\/s\/([^/?#]+)\/?$/);
  if (sourceMatch) {
    const rawProjectId = sourceMatch[1];
    const rawSourceId = sourceMatch[2];
    if (rawProjectId && rawSourceId) {
      const projectId = safeDecode(rawProjectId);
      const sourceId = safeDecode(rawSourceId);
      if (projectId && sourceId && projectId.trim() && sourceId.trim()) {
        return { type: 'source', projectId, sourceId };
      }
    }
    return { type: 'home' };
  }

  // 2. Project draft: #/p/{id}
  const projectMatch = raw.match(/^\/p\/([^/?#]+)\/?$/);
  if (projectMatch) {
    const rawId = projectMatch[1];
    if (rawId) {
      const id = safeDecode(rawId);
      if (id && id.trim()) {
        return { type: 'project', id };
      }
    }
    return { type: 'home' };
  }

  // 3. Conversation: #/c/{id}
  const convMatch = raw.match(/^\/c\/([^/?#]+)\/?$/);
  if (convMatch) {
    const rawId = convMatch[1];
    if (rawId) {
      const id = safeDecode(rawId);
      if (id && id.trim()) {
        return { type: 'conversation', id };
      }
    }
    return { type: 'home' };
  }

  // 4. Search: #/search?q={query} or #/search
  const searchMatch = raw.match(/^\/search(\?(.*))?$/);
  if (searchMatch) {
    const queryPart = searchMatch[2] || '';
    try {
      const params = new URLSearchParams(queryPart);
      const query = params.get('q') ?? '';
      return { type: 'search', query };
    } catch {
      return { type: 'search', query: '' };
    }
  }

  // 5. Fallback: Home
  return { type: 'home' };
}

/**
 * Serializes a typed Route into a URL hash string.
 */
export function routeToHash(route: Route): string {
  switch (route.type) {
    case 'home':
      return '#/';
    case 'project':
      return `#/p/${encodeURIComponent(route.id)}`;
    case 'source':
      return `#/p/${encodeURIComponent(route.projectId)}/s/${encodeURIComponent(route.sourceId)}`;
    case 'conversation':
      return `#/c/${encodeURIComponent(route.id)}`;
    case 'search':
      return route.query ? `#/search?q=${encodeURIComponent(route.query)}` : '#/search';
    default:
      return '#/';
  }
}

export function useHashRoute(): {
  route: Route;
  navigate: (to: Route, opts?: { replace?: boolean }) => void;
} {
  const [route, setRoute] = useState<Route>(() => {
    if (typeof window === 'undefined' || !window.location) {
      return { type: 'home' };
    }
    return parseHash(window.location.hash);
  });

  const routeRef = useRef(route);
  routeRef.current = route;

  const navigate = useCallback((to: Route, opts?: { replace?: boolean }) => {
    const rawHash = routeToHash(to);
    const cleanPath = rawHash.replace(/^#+/, '');
    const newHash = `#${cleanPath}`;

    if (typeof window !== 'undefined' && window.location) {
      const currentRawHash = window.location.hash || '';
      const currentCleanPath = currentRawHash.replace(/^#+/, '');
      const currentNormalizedHash = `#${currentCleanPath}`;

      // Avoid redundant history entries when pushing identical hash
      if (!opts?.replace && currentNormalizedHash === newHash) {
        setRoute(to);
        return;
      }

      if (opts?.replace) {
        if (window.history && typeof window.history.replaceState === 'function') {
          try {
            const url = new URL(window.location.href);
            url.hash = newHash;
            window.history.replaceState(null, '', url.href);
          } catch {
            window.location.hash = newHash;
          }
        } else if (typeof window.location.replace === 'function') {
          window.location.replace(newHash);
        } else {
          window.location.hash = newHash;
        }
      } else {
        if (window.history && typeof window.history.pushState === 'function') {
          try {
            const url = new URL(window.location.href);
            url.hash = newHash;
            window.history.pushState(null, '', url.href);
          } catch {
            window.location.hash = newHash;
          }
        } else {
          window.location.hash = newHash;
        }
      }
    }
    setRoute(to);
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.addEventListener) {
      return;
    }

    const handleRouteChange = () => {
      const parsed = parseHash(window.location ? window.location.hash : '');
      setRoute(parsed);
    };

    window.addEventListener('hashchange', handleRouteChange);
    window.addEventListener('popstate', handleRouteChange);
    return () => {
      window.removeEventListener('hashchange', handleRouteChange);
      window.removeEventListener('popstate', handleRouteChange);
    };
  }, []);

  return { route, navigate };
}
