// Brand types for IDs — prevents mixing different ID types
export type ProjectId = string & { readonly __brand: 'ProjectId' }
export type TrackId   = string & { readonly __brand: 'TrackId' }
export type ClipId    = string & { readonly __brand: 'ClipId' }
export type PatternId = string & { readonly __brand: 'PatternId' }
export type NoteId    = string & { readonly __brand: 'NoteId' }
export type FragmentId = string & { readonly __brand: 'FragmentId' }
export type FragmentEntryId = string & { readonly __brand: 'FragmentEntryId' }
export type InstrumentId = string & { readonly __brand: 'InstrumentId' }

// Helper to create IDs (simple random for MVP1)
export function newId<T extends string>(): T {
  return Math.random().toString(36).slice(2, 14) as T
}
