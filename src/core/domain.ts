import type { VideoRef } from './transcript';

export interface Project {
  id: string;
  name: string;
  description?: string;
  createdAt: number;
  updatedAt: number;
}

export type SourceType = 'video';

export interface Source {
  id: string;
  type: SourceType;
  canonicalKey: string;
  title: string;
  url: string;
  video?: VideoRef;
  createdAt: number;
  updatedAt: number;
}

export interface ProjectSource {
  id: string;
  projectId: string;
  sourceId: string;
  addedAt: number;
}
