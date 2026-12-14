import React, { createContext, useContext, useEffect, useRef, useState } from 'react';
import { api } from '../api/client';
import {
  decryptNoteEnvelope,
  decryptWithSessionKey,
  encryptNoteContent,
  encryptWithSessionKey,
  generateSalt,
  isEncryptedContent,
  isLegacyV1Encrypted,
  migrateV1ToV2,
} from '../utils/crypto';

export interface UnlockedNoteSession {
  key: CryptoKey;
  saltHex: string;
  iterations: number;
}
import type {
  ActiveView,
  BacklinkItem,
  Note,
  NoteMetadata,
  NoteSummary,
  OutgoingLinkItem,
  SaveStatus,
  SystemDiagnostics,
  TreeNode,
  VaultInfo,
} from '../types';

export interface VaultContextType {
  // Navigation & Selection
  selectedNodeId: string | null;
  activeNoteId: string | null;
  activeNote: Note | null;
  treeNodes: TreeNode[];
  hierarchyTree: TreeNode[];
  notesSummary: NoteSummary[];
  notes: NoteSummary[];
  openTabs: string[];
  activeView: ActiveView;
  activeTab: 'editor' | 'preview' | 'graph' | 'table';
  saveStatus: SaveStatus;
  saveError: string | null;
  isLoading: boolean;
  isSaving: boolean;
  lastSavedTime: Date | null;
  vaultInfo: VaultInfo | null;

  // Panes & Reader Mode
  isLeftPaneOpen: boolean;
  isRightPaneOpen: boolean;
  toggleLeftPane: () => void;
  toggleRightPane: () => void;
  isReaderMode: boolean;
  setIsReaderMode: (open: boolean) => void;
  toggleReaderMode: () => void;

  // Inspector details
  backlinks: BacklinkItem[];
  outgoingLinks: OutgoingLinkItem[];
  systemHealth: SystemDiagnostics | null;

  // Modals
  searchModalOpen: boolean;
  setSearchModalOpen: (open: boolean) => void;
  exportModalOpen: boolean;
  setExportModalOpen: (open: boolean) => void;
  backupModalOpen: boolean;
  setBackupModalOpen: (open: boolean) => void;
  importModalOpen: boolean;
  setImportModalOpen: (open: boolean) => void;
  settingsModalOpen: boolean;
  setSettingsModalOpen: (open: boolean) => void;
  diagnosticsModalOpen: boolean;
  setDiagnosticsModalOpen: (open: boolean) => void;
  createNoteModalOpen: boolean;
  setCreateNoteModalOpen: (open: boolean) => void;
  vaultPickerModalOpen: boolean;
  setVaultPickerModalOpen: (open: boolean) => void;
  syncModalOpen: boolean;
  setSyncModalOpen: (open: boolean) => void;
  noteLockModalOpen: boolean;
  setNoteLockModalOpen: (open: boolean) => void;

  // Security / Note Locking
  isNoteLocked: (note: Note | null) => boolean;
  isNoteUnlockedInSession: (noteId: string) => boolean;
  unlockLockedNote: (noteId: string, password: string) => Promise<void>;
  lockNoteWithPassword: (noteId: string, password: string) => Promise<void>;
  removeNotePassword: (noteId: string) => Promise<void>;
  relockNoteInSession: (noteId: string) => Promise<void>;
  relockAllNotes: () => Promise<void>;
  autoRelockMinutes: number;
  setAutoRelockMinutes: (minutes: number) => void;

  // Actions
  selectNode: (id: string | null) => Promise<void>;
  selectNote: (id: string | null) => Promise<void>;
  openTab: (id: string) => void;
  closeTab: (id: string) => void;
  setActiveView: (view: ActiveView) => void;
  setActiveTab: (tab: 'editor' | 'preview' | 'graph' | 'table') => void;
  updateActiveNoteContent: (content: string) => void;
  updateActiveNoteMetadata: (meta: Partial<NoteMetadata>) => Promise<void>;
  saveCurrentNote: () => Promise<void>;
  saveActiveNote: () => Promise<void>;
  createNewNote: (
    title: string,
    parent_id?: string | null,
    content?: string,
    tags?: string[],
    note_type?: string
  ) => Promise<Note>;
  createNote: (data: {
    title: string;
    parent_id?: string | null;
    content?: string;
    tags?: string[];
    note_type?: string;
  }) => Promise<Note>;
  deleteCurrentNote: (id?: string) => Promise<void>;
  deleteNote: (id: string) => Promise<void>;
  moveNote: (id: string, new_parent_id: string | null) => Promise<void>;
  refreshAllData: () => Promise<void>;
  refreshVault: () => Promise<void>;
  prepareVaultSwitch: () => Promise<void>;
}

const VaultContext = createContext<VaultContextType | undefined>(undefined);

export const VaultProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [activeNote, setActiveNote] = useState<Note | null>(null);
  const [treeNodes, setTreeNodes] = useState<TreeNode[]>([]);
  const [notesSummary, setNotesSummary] = useState<NoteSummary[]>([]);
  const [openTabs, setOpenTabs] = useState<string[]>([]);
  const [activeView, setActiveView] = useState<ActiveView>('editor');
  const [saveStatus, setSaveStatus] = useState<SaveStatus>('saved');
  const [saveError, setSaveError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [lastSavedTime, setLastSavedTime] = useState<Date | null>(null);
  const [vaultInfo, setVaultInfo] = useState<VaultInfo | null>(null);

  const [isLeftPaneOpen, setIsLeftPaneOpen] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 768 : true
  );
  const [isRightPaneOpen, setIsRightPaneOpen] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1024 : true
  );
  const [isReaderMode, setIsReaderMode] = useState(false);

  const [backlinks, setBacklinks] = useState<BacklinkItem[]>([]);
  const [outgoingLinks, setOutgoingLinks] = useState<OutgoingLinkItem[]>([]);
  const [systemHealth, setSystemHealth] = useState<SystemDiagnostics | null>(null);

  // Modals
  const [searchModalOpen, setSearchModalOpen] = useState(false);
  const [exportModalOpen, setExportModalOpen] = useState(false);
  const [backupModalOpen, setBackupModalOpen] = useState(false);
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [settingsModalOpen, setSettingsModalOpen] = useState(false);
  const [diagnosticsModalOpen, setDiagnosticsModalOpen] = useState(false);
  const [createNoteModalOpen, setCreateNoteModalOpen] = useState(false);
  const [vaultPickerModalOpen, setVaultPickerModalOpen] = useState(false);
  const [syncModalOpen, setSyncModalOpen] = useState(false);
  const [noteLockModalOpen, setNoteLockModalOpen] = useState(false);

  // In-session unlocked non-extractable CryptoKey sessions: noteId -> { key, saltHex, iterations }
  // Raw passwords are NEVER stored in React state, refs, or browser storage.
  const [unlockedSessions, setUnlockedSessions] = useState<Record<string, UnlockedNoteSession>>({});
  const unlockedSessionsRef = useRef<Record<string, UnlockedNoteSession>>({});
  unlockedSessionsRef.current = unlockedSessions;

  const [autoRelockMinutes, setAutoRelockMinutesState] = useState<number>(() => {
    try {
      const saved = localStorage.getItem('vault_auto_relock_minutes');
      if (saved !== null) {
        const parsed = parseInt(saved, 10);
        if (!Number.isNaN(parsed) && parsed >= 0) return parsed;
      }
    } catch {}
    return 15;
  });

  const setAutoRelockMinutes = (minutes: number) => {
    const safe = Math.max(0, Math.min(240, Math.round(minutes)));
    setAutoRelockMinutesState(safe);
    try {
      localStorage.setItem('vault_auto_relock_minutes', String(safe));
    } catch {}
  };

  // Debounced autosave timer
  const autosaveTimerRef = useRef<any>(null);
  const pendingContentRef = useRef<string | null>(null);

  const isNoteLocked = (note: Note | null): boolean => {
    if (!note) return false;
    return note.metadata.custom_properties?.is_locked === true || isEncryptedContent(note.content);
  };

  const isNoteUnlockedInSession = (noteId: string): boolean => {
    return Boolean(unlockedSessions[noteId]);
  };

  const unlockLockedNote = async (noteId: string, password: string) => {
    const targetNote =
      activeNote && activeNote.metadata.id === noteId
        ? activeNote
        : await api.getNote(noteId);

    const legacySalt = targetNote.metadata.custom_properties?.lock_salt;
    const rawPayload = targetNote.content;

    if (isLegacyV1Encrypted(rawPayload)) {
      if (!legacySalt) {
        throw new Error('Legacy v1 note is missing lock_salt metadata.');
      }
      // Safe controlled migration: decrypt v1 -> encrypt v2 -> verify -> persist
      const migrated = await migrateV1ToV2(rawPayload, password, legacySalt, noteId);
      const updatedProps = { ...(targetNote.metadata.custom_properties || {}) };
      updatedProps.is_locked = true;
      updatedProps.lock_version = 2;
      delete updatedProps.lock_salt;
      delete updatedProps.lock_hash;

      try {
        const persisted = await api.updateNote(noteId, {
          content: migrated.v2Encrypted,
          custom_properties: updatedProps,
          expected_hash: targetNote.metadata.content_hash,
        });
        setUnlockedSessions(prev => ({
          ...prev,
          [noteId]: { key: migrated.key, saltHex: migrated.saltHex, iterations: migrated.iterations },
        }));
        setActiveNote({ ...persisted, content: migrated.plaintext });
        return;
      } catch (persistErr) {
        // Fallback: keep decrypted session in memory without overwriting v1 on disk
        console.warn('v1->v2 persistence deferred due to save error:', persistErr);
        const v1Dec = await decryptNoteEnvelope(rawPayload, password, legacySalt, noteId);
        setUnlockedSessions(prev => ({
          ...prev,
          [noteId]: { key: v1Dec.key, saltHex: v1Dec.saltHex, iterations: v1Dec.iterations },
        }));
        setActiveNote({ ...targetNote, content: v1Dec.plaintext });
        return;
      }
    }

    const dec = await decryptNoteEnvelope(rawPayload, password, legacySalt, noteId);
    setUnlockedSessions(prev => ({
      ...prev,
      [noteId]: { key: dec.key, saltHex: dec.saltHex, iterations: dec.iterations },
    }));
    setActiveNote({ ...targetNote, content: dec.plaintext });
    setSaveStatus('saved');
    setSaveError(null);
  };

  const relockNoteInSession = async (noteId: string) => {
    if (autosaveTimerRef.current) {
      clearTimeout(autosaveTimerRef.current);
      autosaveTimerRef.current = null;
    }
    if (pendingContentRef.current !== null && activeNote?.metadata.id === noteId && unlockedSessionsRef.current[noteId]) {
      await saveCurrentNote();
    }
    pendingContentRef.current = null;
    setUnlockedSessions(prev => {
      const copy = { ...prev };
      delete copy[noteId];
      return copy;
    });
    if (activeNote?.metadata.id === noteId) {
      await loadNoteDetails(noteId);
    }
  };

  const relockAllNotes = async () => {
    if (autosaveTimerRef.current) {
      clearTimeout(autosaveTimerRef.current);
      autosaveTimerRef.current = null;
    }
    if (pendingContentRef.current !== null && activeNote && unlockedSessionsRef.current[activeNote.metadata.id]) {
      await saveCurrentNote();
    }
    pendingContentRef.current = null;
    const hadUnlocked = Object.keys(unlockedSessionsRef.current).length > 0;
    setUnlockedSessions({});
    unlockedSessionsRef.current = {};
    if (hadUnlocked && activeNote && isNoteLocked(activeNote)) {
      await loadNoteDetails(activeNote.metadata.id);
    }
  };

  const lockNoteWithPassword = async (noteId: string, password: string) => {
    if (!activeNote || activeNote.metadata.id !== noteId) return;
    const currentPlaintext = pendingContentRef.current ?? activeNote.content;

    const salt = generateSalt();
    const { encrypted, key, iterations } = await encryptNoteContent(
      currentPlaintext,
      password,
      salt,
      noteId
    );
    // Verify round-trip before persisting
    const verified = await decryptWithSessionKey(encrypted, key, noteId);
    if (verified !== currentPlaintext) {
      throw new Error('Encryption verification failed; note was not modified.');
    }

    const updatedProps: Record<string, any> = {
      ...(activeNote.metadata.custom_properties || {}),
      is_locked: true,
      lock_version: 2,
    };
    delete updatedProps.lock_salt;
    delete updatedProps.lock_hash;

    setSaveStatus('saving');
    try {
      const updated = await api.updateNote(noteId, {
        content: encrypted,
        custom_properties: updatedProps,
        expected_hash: activeNote.metadata.content_hash,
      });

      // Only mark unlocked/protected after encrypted payload is persisted
      setUnlockedSessions(prev => ({
        ...prev,
        [noteId]: { key, saltHex: salt, iterations },
      }));
      setActiveNote({
        ...updated,
        content: currentPlaintext,
      });
      pendingContentRef.current = null;
      try {
        sessionStorage.removeItem(`vault_draft_${activeNote.metadata.id}`);
      } catch {}
      setSaveStatus('saved');
      setLastSavedTime(new Date());
      await refreshTreeAndSummaries();
    } catch (e: any) {
      setSaveStatus('error');
      setSaveError(e.message);
      throw e;
    }
  };

  const removeNotePassword = async (noteId: string) => {
    if (!activeNote || activeNote.metadata.id !== noteId) return;
    if (!unlockedSessionsRef.current[noteId]) {
      throw new Error('Unlock the note before removing password protection.');
    }
    const currentPlaintext = pendingContentRef.current ?? activeNote.content;

    const updatedProps = {
      ...(activeNote.metadata.custom_properties || {}),
    };
    delete updatedProps.is_locked;
    delete updatedProps.lock_version;
    delete updatedProps.lock_salt;
    delete updatedProps.lock_hash;

    setSaveStatus('saving');
    try {
      const updated = await api.updateNote(noteId, {
        content: currentPlaintext,
        custom_properties: updatedProps,
        expected_hash: activeNote.metadata.content_hash,
      });

      setActiveNote(updated);
      pendingContentRef.current = null;
      setUnlockedSessions(prev => {
        const copy = { ...prev };
        delete copy[noteId];
        return copy;
      });
      setSaveStatus('saved');
      setLastSavedTime(new Date());
      await refreshTreeAndSummaries();
    } catch (e: any) {
      setSaveStatus('error');
      setSaveError(e.message);
      throw e;
    }
  };

  const refreshTreeAndSummaries = async () => {
    try {
      const [tree, summaries, cfg] = await Promise.all([
        api.getHierarchyTree(),
        api.getNotesSummary(),
        api.getConfig().catch(() => ({ vault_path: '', config: {} })),
      ]);
      setTreeNodes(tree);
      setNotesSummary(summaries);
      setVaultInfo({
        name: cfg.config?.vault_name || 'Local Vault',
        vault_path: cfg.vault_path || '',
        note_count: summaries.length,
        attachment_count: 0,
      });
    } catch (e) {
      console.error('Error refreshing tree and summaries:', e);
    }
  };

  const refreshSystemHealth = async () => {
    try {
      const diag = await api.getDiagnostics();
      setSystemHealth(diag);
    } catch (e) {
      console.error('Error fetching diagnostics:', e);
    }
  };

  const refreshAllData = async () => {
    setIsLoading(true);
    try {
      await Promise.all([refreshTreeAndSummaries(), refreshSystemHealth()]);
      if (selectedNodeId) {
        await loadNoteDetails(selectedNodeId);
      }
    } finally {
      setIsLoading(false);
    }
  };

  const loadNoteDetails = async (id: string) => {
    try {
      const [note, bLinks, oLinks] = await Promise.all([
        api.getNote(id),
        api.getBacklinks(id),
        api.getOutgoingLinks(id),
      ]);

      let content = note.content;
      const isLocked = note.metadata.custom_properties?.is_locked === true || isEncryptedContent(note.content);
      const session = unlockedSessionsRef.current[id];

      if (isLocked && session) {
        try {
          content = await decryptWithSessionKey(note.content, session.key, id);
        } catch {
          // Session key doesn't match or payload changed; drop stale session
          setUnlockedSessions(prev => {
            const copy = { ...prev };
            delete copy[id];
            return copy;
          });
        }
      }

      setActiveNote({ ...note, content });
      setBacklinks(bLinks);
      setOutgoingLinks(oLinks);
      setSaveStatus('saved');
      setSaveError(null);
    } catch (e: any) {
      console.error(`Error loading note ${id}:`, e);
      setSaveError(e.message);
    }
  };

  const selectNode = async (id: string | null) => {
    if (id === selectedNodeId) return;

    // If there's unsaved pending content, flush save before navigating
    if (pendingContentRef.current !== null && activeNote && selectedNodeId) {
      await saveCurrentNote();
    }

    setSelectedNodeId(id);
    if (id) {
      if (!openTabs.includes(id)) {
        setOpenTabs(prev => [...prev, id]);
      }
      if (typeof window !== 'undefined' && window.innerWidth < 768) {
        setIsLeftPaneOpen(false);
      }
      await loadNoteDetails(id);
    } else {
      setActiveNote(null);
      setBacklinks([]);
      setOutgoingLinks([]);
    }
  };

  const prepareVaultSwitch = async () => {
    if (autosaveTimerRef.current) {
      clearTimeout(autosaveTimerRef.current);
      autosaveTimerRef.current = null;
    }
    if (pendingContentRef.current !== null && activeNote && selectedNodeId) {
      if (!isNoteLocked(activeNote) || unlockedSessionsRef.current[selectedNodeId]) {
        await saveCurrentNote();
      }
    }
    pendingContentRef.current = null;
    setUnlockedSessions({});
    unlockedSessionsRef.current = {};
    setSelectedNodeId(null);
    setActiveNote(null);
    setOpenTabs([]);
    setBacklinks([]);
    setOutgoingLinks([]);
    setIsReaderMode(false);
  };

  const openTab = (id: string) => {
    if (!openTabs.includes(id)) {
      setOpenTabs(prev => [...prev, id]);
    }
    selectNode(id);
  };

  const closeTab = (id: string) => {
    const nextTabs = openTabs.filter(t => t !== id);
    setOpenTabs(nextTabs);
    if (selectedNodeId === id) {
      if (nextTabs.length > 0) {
        selectNode(nextTabs[nextTabs.length - 1]);
      } else {
        selectNode(null);
      }
    }
  };

  const saveCurrentNote = async () => {
    if (!activeNote) return;
    if (autosaveTimerRef.current) {
      clearTimeout(autosaveTimerRef.current);
      autosaveTimerRef.current = null;
    }

    const currentPlaintext = pendingContentRef.current ?? activeNote.content;
    let contentToSave = currentPlaintext;

    const isLocked = activeNote.metadata.custom_properties?.is_locked === true;
    const session = unlockedSessionsRef.current[activeNote.metadata.id];

    if (isLocked) {
      if (!session) {
        setSaveStatus('error');
        setSaveError('Note is locked; cannot save without active decryption key.');
        return;
      }
      try {
        contentToSave = await encryptWithSessionKey(
          currentPlaintext,
          session.key,
          session.saltHex,
          activeNote.metadata.id,
          session.iterations
        );
      } catch (err: any) {
        console.error('Failed to encrypt note content during save:', err);
        setSaveStatus('error');
        setSaveError(err?.message || 'Encryption failed; plaintext was not sent.');
        return;
      }
    }

    setSaveStatus('saving');

    try {
      const updated = await api.updateNote(activeNote.metadata.id, {
        content: contentToSave,
        expected_hash: activeNote.metadata.content_hash,
      });
      setActiveNote({
        ...updated,
        content: currentPlaintext,
      });
      pendingContentRef.current = null;
      try {
        sessionStorage.removeItem(`vault_draft_${activeNote.metadata.id}`);
      } catch {}
      setSaveStatus('saved');
      setSaveError(null);
      setLastSavedTime(new Date());

      // Refresh inspector links
      const [bLinks, oLinks] = await Promise.all([
        api.getBacklinks(updated.metadata.id),
        api.getOutgoingLinks(updated.metadata.id),
      ]);
      setBacklinks(bLinks);
      setOutgoingLinks(oLinks);
    } catch (e: any) {
      console.error('Save failed:', e);
      if (e.message?.includes('Conflict')) {
        setSaveStatus('conflict');
      } else {
        setSaveStatus('error');
      }
      setSaveError(e.message);
    }
  };

  const updateActiveNoteContent = (newContent: string) => {
    if (!activeNote) return;
    pendingContentRef.current = newContent;
    setSaveStatus('unsaved');

    // Persist unsaved draft in sessionStorage only for unlocked plaintext notes
    if (!isNoteLocked(activeNote)) {
      try {
        sessionStorage.setItem(`vault_draft_${activeNote.metadata.id}`, newContent);
      } catch {}
    }

    if (autosaveTimerRef.current) {
      clearTimeout(autosaveTimerRef.current);
    }

    autosaveTimerRef.current = setTimeout(() => {
      saveCurrentNote();
    }, 2000);
  };

  const updateActiveNoteMetadata = async (metaUpdates: Partial<NoteMetadata>) => {
    if (!activeNote) return;
    setSaveStatus('saving');
    try {
      const updated = await api.updateNote(activeNote.metadata.id, {
        title: metaUpdates.title,
        tags: metaUpdates.tags,
        aliases: metaUpdates.aliases,
        note_type: metaUpdates.note_type,
        relations: metaUpdates.relations,
        custom_properties: metaUpdates.custom_properties,
      });
      setActiveNote(prev => prev ? {
        ...updated,
        content: pendingContentRef.current ?? prev.content,
      } : updated);
      setSaveStatus('saved');
      setLastSavedTime(new Date());
      await refreshTreeAndSummaries();
    } catch (e: any) {
      console.error('Metadata update failed:', e);
      setSaveStatus('error');
      setSaveError(e.message);
    }
  };

  const createNewNote = async (
    title: string,
    parent_id?: string | null,
    content: string = '',
    tags: string[] = [],
    note_type: string = 'standard'
  ) => {
    const note = await api.createNote({
      title,
      parent_id,
      content,
      tags,
      note_type,
    });
    await refreshTreeAndSummaries();
    await selectNode(note.metadata.id);
    return note;
  };

  const deleteCurrentNote = async (targetId?: string) => {
    const id = targetId || selectedNodeId;
    if (!id) return;
    await api.deleteNote(id);
    closeTab(id);
    await refreshTreeAndSummaries();
  };

  const moveNote = async (id: string, new_parent_id: string | null) => {
    await api.moveNote(id, new_parent_id);
    await refreshTreeAndSummaries();
    if (selectedNodeId === id) {
      await loadNoteDetails(id);
    }
  };

  // Inactivity auto-relock timer (skips locking if a save is pending or in flight)
  useEffect(() => {
    if (autoRelockMinutes <= 0 || Object.keys(unlockedSessions).length === 0) return;

    let idleTimer: any = null;
    const timeoutMs = autoRelockMinutes * 60 * 1000;

    const resetTimer = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        if (pendingContentRef.current !== null || saveStatus === 'saving') {
          resetTimer();
          return;
        }
        relockAllNotes().catch(() => {});
      }, timeoutMs);
    };

    const events = ['keydown', 'mousedown', 'touchstart'];
    events.forEach(ev => window.addEventListener(ev, resetTimer, { passive: true }));
    resetTimer();

    return () => {
      if (idleTimer) clearTimeout(idleTimer);
      events.forEach(ev => window.removeEventListener(ev, resetTimer));
    };
  }, [autoRelockMinutes, unlockedSessions, saveStatus]);

  // Clear key references on tab close / unload
  useEffect(() => {
    const handleUnload = () => {
      unlockedSessionsRef.current = {};
    };
    window.addEventListener('beforeunload', handleUnload);
    return () => window.removeEventListener('beforeunload', handleUnload);
  }, []);

  // Initial load
  useEffect(() => {
    refreshAllData().then(() => {
      api.getNotesSummary().then(summaries => {
        if (summaries.length > 0 && !selectedNodeId) {
          selectNode(summaries[0].id);
        }
      });
    });
  }, []);

  return (
    <VaultContext.Provider
      value={{
        selectedNodeId,
        activeNoteId: selectedNodeId,
        activeNote,
        treeNodes,
        hierarchyTree: treeNodes,
        notesSummary,
        notes: notesSummary,
        openTabs,
        activeView,
        activeTab: activeView,
        saveStatus,
        saveError,
        isLoading,
        isSaving: saveStatus === 'saving',
        lastSavedTime,
        vaultInfo,
        isLeftPaneOpen,
        isRightPaneOpen,
        toggleLeftPane: () => setIsLeftPaneOpen(p => !p),
        toggleRightPane: () => setIsRightPaneOpen(p => !p),
        isReaderMode,
        setIsReaderMode,
        toggleReaderMode: () => setIsReaderMode(p => !p),
        backlinks,
        outgoingLinks,
        systemHealth,
        searchModalOpen,
        setSearchModalOpen,
        exportModalOpen,
        setExportModalOpen,
        backupModalOpen,
        setBackupModalOpen,
        importModalOpen,
        setImportModalOpen,
        settingsModalOpen,
        setSettingsModalOpen,
        diagnosticsModalOpen,
        setDiagnosticsModalOpen,
        createNoteModalOpen,
        setCreateNoteModalOpen,
        vaultPickerModalOpen,
        setVaultPickerModalOpen,
        syncModalOpen,
        setSyncModalOpen,
        noteLockModalOpen,
        setNoteLockModalOpen,
        isNoteLocked,
        isNoteUnlockedInSession,
        unlockLockedNote,
        lockNoteWithPassword,
        removeNotePassword,
        relockNoteInSession,
        relockAllNotes,
        autoRelockMinutes,
        setAutoRelockMinutes,
        selectNode,
        selectNote: selectNode,
        openTab,
        closeTab,
        setActiveView,
        setActiveTab: setActiveView,
        updateActiveNoteContent,
        updateActiveNoteMetadata,
        saveCurrentNote,
        saveActiveNote: saveCurrentNote,
        createNewNote,
        createNote: (data) =>
          createNewNote(
            data.title,
            data.parent_id,
            data.content,
            data.tags,
            data.note_type
          ),
        deleteCurrentNote,
        deleteNote: deleteCurrentNote,
        moveNote,
        refreshAllData,
        refreshVault: refreshAllData,
        prepareVaultSwitch,
      }}
    >
      {children}
    </VaultContext.Provider>
  );
};

export const useVault = () => {
  const ctx = useContext(VaultContext);
  if (!ctx) throw new Error('useVault must be used within VaultProvider');
  return ctx;
};
