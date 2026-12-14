import React, { useState } from 'react';
import { useVault } from '../../state/VaultContext';
import { Badge } from '../ui/Badge';
import { BookOpen, Code, Eye, Lock } from 'lucide-react';

interface MarkdownPreviewProps {
  readerMode?: boolean;
}

export const MarkdownPreview: React.FC<MarkdownPreviewProps> = ({ readerMode = false }) => {
  const { activeNote, selectNode, notesSummary, setIsReaderMode, isNoteLocked, isNoteUnlockedInSession, setActiveTab } = useVault();
  const [showRaw, setShowRaw] = useState(false);

  if (!activeNote) {
    return (
      <div className="flex-1 flex items-center justify-center text-vault-400 text-sm p-6 text-center">
        Select a note to preview or read.
      </div>
    );
  }

  if (isNoteLocked(activeNote) && !isNoteUnlockedInSession(activeNote.metadata.id)) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center p-6 text-center space-y-3">
        <Lock size={28} className="text-amber-400" />
        <h2 className="text-base font-bold text-vault-900 dark:text-vault-100">
          {activeNote.metadata.title}
        </h2>
        <p className="text-xs text-vault-400 max-w-xs">
          This note is locked and encrypted. Unlock it in the Editor view to preview or read.
        </p>
        {!readerMode && (
          <button
            type="button"
            onClick={() => setActiveTab('editor')}
            className="px-3 py-1.5 rounded-lg bg-[var(--accent-primary)] text-vault-950 text-xs font-semibold"
          >
            Go to Editor to Unlock
          </button>
        )}
      </div>
    );
  }

  const { metadata, content } = activeNote;
  const canvasBg = metadata.custom_properties?.canvas_bg || 'plain';
  const bgClass =
    canvasBg === 'ruled'
      ? 'note-bg-ruled'
      : canvasBg === 'dots'
        ? 'note-bg-dots'
        : canvasBg === 'grid'
          ? 'note-bg-grid'
          : 'note-bg-plain';

  const isHtml = /<[a-z][\s\S]*>/i.test(content);

  // Simple HTML renderer for preview mode that converts [[wikilinks]] to clickable links
  const renderPreviewContent = (text: string) => {
    // If it's HTML from Tiptap, render it via dangerouslySetInnerHTML
    if (isHtml) {
      // Process wikilinks inside HTML
      const processedHtml = text.replace(
        /\[\[([^\]\|#]+)(?:#([^\]\|]+))?(?:\|([^\]]+))?\]\]/g,
        (_match, targetTitle, _anchor, display) => {
          const title = (display || targetTitle).trim();
          const target = notesSummary.find(
            n => n.title.toLowerCase() === targetTitle.trim().toLowerCase() || n.id === targetTitle.trim()
          );
          if (target) {
            return `<a href="#${target.id}" class="text-[var(--accent-primary)] font-semibold underline decoration-[var(--accent-primary)]/40 hover:opacity-80">${title}</a>`;
          }
          return `<span class="text-red-400 line-through" title="Broken link">${title}</span>`;
        }
      );

      return (
        <div
          className="prose dark:prose-invert max-w-none text-sm leading-relaxed"
          dangerouslySetInnerHTML={{ __html: processedHtml }}
          onClick={(e) => {
            const target = e.target as HTMLElement;
            if (target.tagName === 'A' && target.getAttribute('href')?.startsWith('#')) {
              e.preventDefault();
              const id = target.getAttribute('href')?.slice(1);
              if (id) selectNode(id);
            }
          }}
        />
      );
    }

    // Markdown text renderer with wikilinks
    const parts = [];
    const regex = /\[\[([^\]\|#]+)(?:#([^\]\|]+))?(?:\|([^\]]+))?\]\]/g;
    let lastIndex = 0;
    let match;

    while ((match = regex.exec(text)) !== null) {
      if (match.index > lastIndex) {
        parts.push(text.substring(lastIndex, match.index));
      }

      const targetTitle = match[1].trim();
      const display = match[3]?.trim() || targetTitle;
      const targetNote = notesSummary.find(
        n => n.title.toLowerCase() === targetTitle.toLowerCase() || n.id === targetTitle
      );

      parts.push(
        <button
          key={match.index}
          onClick={() => targetNote && selectNode(targetNote.id)}
          className={`inline font-semibold px-1 py-0.5 rounded transition-colors ${
            targetNote
              ? 'text-[var(--accent-primary)] hover:bg-[var(--accent-muted)] underline decoration-[var(--accent-primary)]/40 underline-offset-2'
              : 'text-red-400 line-through'
          }`}
          title={targetNote ? `Go to "${targetNote.title}"` : `Broken link: "${targetTitle}"`}
        >
          {display}
        </button>
      );

      lastIndex = regex.lastIndex;
    }

    if (lastIndex < text.length) {
      parts.push(text.substring(lastIndex));
    }

    return (
      <div className="prose dark:prose-invert max-w-none text-sm text-vault-800 dark:text-vault-200 leading-relaxed whitespace-pre-wrap">
        {parts}
      </div>
    );
  };

  return (
    <div className={`flex-1 flex flex-col h-full bg-white dark:bg-vault-900 overflow-hidden select-text ${bgClass}`}>
      {/* Header bar (hidden in Reader Mode for zero distractions) */}
      {!readerMode && (
        <div className="h-10 px-3 sm:px-6 bg-vault-50/80 dark:bg-vault-950/50 backdrop-blur-md border-b border-vault-200 dark:border-vault-800 flex items-center justify-between gap-2 shrink-0 select-none">
          <div className="flex items-center gap-1.5 sm:gap-2 overflow-x-auto scrollbar-none">
            <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-[var(--accent-muted)] text-[var(--accent-primary)] uppercase tracking-wider shrink-0">
              {metadata.note_type}
            </span>
            {metadata.tags.map(t => (
              <Badge key={t} variant="default" size="sm">
                #{t}
              </Badge>
            ))}
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => setIsReaderMode(true)}
              className="flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-[var(--accent-primary)] bg-[var(--accent-muted)] hover:opacity-90 rounded-lg transition-colors"
              title="Open distraction-free Reader Mode"
            >
              <BookOpen size={13} />
              <span className="hidden sm:inline">Reader Mode</span>
            </button>
            <button
              type="button"
              onClick={() => setShowRaw(!showRaw)}
              className="flex items-center gap-1.5 px-2.5 py-1 text-xs text-vault-600 dark:text-vault-400 hover:bg-vault-200 dark:hover:bg-vault-800 rounded-lg transition-colors"
            >
              {showRaw ? <Eye size={13} /> : <Code size={13} />}
              <span className="hidden sm:inline">{showRaw ? 'Rendered View' : 'Raw Content'}</span>
            </button>
          </div>
        </div>
      )}

      {/* Content */}
      <div className={`flex-1 overflow-y-auto ${readerMode ? 'px-4 py-12 sm:px-10 sm:py-14' : 'px-4 py-6 sm:p-10'}`}>
        <div className="max-w-3xl mx-auto">
          {readerMode && metadata.tags.length > 0 && (
            <div className="flex items-center flex-wrap gap-1.5 mb-3">
              <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-[var(--accent-muted)] text-[var(--accent-primary)] uppercase tracking-wider">
                {metadata.note_type}
              </span>
              {metadata.tags.map(t => (
                <Badge key={t} variant="default" size="sm">
                  #{t}
                </Badge>
              ))}
            </div>
          )}

          <h1 className="text-2xl sm:text-4xl font-extrabold tracking-tight text-vault-900 dark:text-vault-50 mb-6 pb-3 border-b border-vault-200 dark:border-vault-800">
            {metadata.title}
          </h1>

          {showRaw && !readerMode ? (
            <pre className="p-4 bg-vault-100 dark:bg-vault-800/80 rounded-2xl font-mono text-xs text-vault-800 dark:text-vault-200 border border-vault-200 dark:border-vault-700/80 overflow-x-auto whitespace-pre-wrap">
              {content}
            </pre>
          ) : (
            renderPreviewContent(content)
          )}
        </div>
      </div>
    </div>
  );
};
