import React, { useState, useRef, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { Editor } from '@tiptap/react';
import {
  Bold,
  Bookmark,
  CheckSquare,
  ChevronDown,
  Code,
  FileCode,
  Heading1,
  Heading2,
  Heading3,
  Highlighter,
  Image as ImageIcon,
  Italic,
  Layers,
  Link,
  List,
  ListOrdered,
  Minus,
  Quote,
  Strikethrough,
  Table as TableIcon,
  Trash2,
} from 'lucide-react';

interface EditorToolbarProps {
  editor: Editor | null;
  onInsertLink: () => void;
  onInsertImage: () => void;
  canvasBg?: string;
  onChangeCanvasBg?: (bg: string) => void;
}

export const EditorToolbar: React.FC<EditorToolbarProps> = ({
  editor,
  onInsertLink,
  onInsertImage,
  canvasBg = 'plain',
  onChangeCanvasBg,
}) => {
  const [dividerMenuOpen, setDividerMenuOpen] = useState(false);
  const [bgMenuOpen, setBgMenuOpen] = useState(false);
  const [menuPos, setMenuPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });

  const dividerRef = useRef<HTMLDivElement>(null);
  const bgRef = useRef<HTMLDivElement>(null);
  const dividerPortalRef = useRef<HTMLDivElement>(null);
  const bgPortalRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        dividerRef.current &&
        !dividerRef.current.contains(target) &&
        (!dividerPortalRef.current || !dividerPortalRef.current.contains(target))
      ) {
        setDividerMenuOpen(false);
      }
      if (
        bgRef.current &&
        !bgRef.current.contains(target) &&
        (!bgPortalRef.current || !bgPortalRef.current.contains(target))
      ) {
        setBgMenuOpen(false);
      }
    };
    const handleScrollOrResize = () => {
      setDividerMenuOpen(false);
      setBgMenuOpen(false);
    };
    document.addEventListener('mousedown', handleOutside);
    window.addEventListener('resize', handleScrollOrResize);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      window.removeEventListener('resize', handleScrollOrResize);
    };
  }, []);

  const openAnchoredMenu = (el: HTMLElement | null, menuWidth: number, which: 'divider' | 'bg') => {
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const clampedLeft = Math.max(8, Math.min(rect.left, window.innerWidth - menuWidth - 12));
    setMenuPos({ top: rect.bottom + 6, left: clampedLeft });
    if (which === 'divider') {
      setBgMenuOpen(false);
      setDividerMenuOpen(prev => !prev);
    } else {
      setDividerMenuOpen(false);
      setBgMenuOpen(prev => !prev);
    }
  };

  if (!editor) return null;

  const btnClass = (isActive: boolean) =>
    `p-1.5 rounded-lg transition-all duration-150 flex items-center justify-center ${
      isActive
        ? 'bg-[var(--accent-muted)] text-[var(--accent-primary)] shadow-sm font-semibold'
        : 'text-vault-500 hover:text-vault-900 dark:text-vault-400 dark:hover:text-vault-100 hover:bg-vault-100 dark:hover:bg-vault-800/80'
    }`;

  const insertDivider = (type: 'solid' | 'dashed' | 'dotted' | 'block') => {
    if (!editor) return;
    setDividerMenuOpen(false);
    const classMap: Record<typeof type, string | null> = {
      solid: null,
      dashed: 'divider-dashed',
      dotted: 'divider-dotted',
      block: 'divider-block',
    };
    const cls = classMap[type];
    editor
      .chain()
      .focus()
      .insertContent([
        { type: 'horizontalRule', attrs: cls ? { class: cls } : {} },
        { type: 'paragraph' },
      ])
      .run();
  };

  const insertSectionBanner = () => {
    if (!editor) return;
    editor
      .chain()
      .focus()
      .insertContent(
        '<div class="section-banner"><h2>Section Title</h2><p>Key highlights and thoughts for this section...</p></div><p></p>'
      )
      .run();
  };

  const bgOptions = [
    { id: 'plain', label: 'Blank / Plain', hint: 'Default clean canvas' },
    { id: 'ruled', label: 'Notebook Ruled', hint: 'Horizontal notebook lines' },
    { id: 'dots', label: 'Dot Matrix', hint: 'Subtle bullet grid' },
    { id: 'grid', label: 'Graph Paper', hint: 'Squared engineering grid' },
  ];

  return (
    <div className="relative z-20 flex flex-nowrap md:flex-wrap items-center gap-1 px-2.5 sm:px-4 py-1.5 sm:py-2 bg-vault-50 dark:bg-vault-900 border-b border-vault-200 dark:border-vault-800 text-xs shrink-0 select-none overflow-x-auto scrollbar-none">
      {/* Headings Group */}
      <div className="flex items-center gap-0.5 p-0.5 rounded-lg bg-vault-200/40 dark:bg-vault-800/40 border border-vault-200/60 dark:border-vault-700/40">
        <button
          type="button"
          onClick={() => editor.chain().focus().toggleHeading({ level: 1 }).run()}
          className={btnClass(editor.isActive('heading', { level: 1 }))}
          title="Heading 1"
        >
          <Heading1 size={14} />
        </button>
        <button
          type="button"
          onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}
          className={btnClass(editor.isActive('heading', { level: 2 }))}
          title="Heading 2"
        >
          <Heading2 size={14} />
        </button>
        <button
          type="button"
          onClick={() => editor.chain().focus().toggleHeading({ level: 3 }).run()}
          className={btnClass(editor.isActive('heading', { level: 3 }))}
          title="Heading 3"
        >
          <Heading3 size={14} />
        </button>
        <button
          type="button"
          onClick={insertSectionBanner}
          className={btnClass(false)}
          title="Insert Section Banner Callout"
        >
          <Bookmark size={14} className="text-[var(--accent-primary)]" />
        </button>
      </div>

      <div className="w-[1px] h-4 bg-vault-200 dark:bg-vault-800 mx-1" />

      {/* Inline Formatting Group */}
      <div className="flex items-center gap-0.5 p-0.5 rounded-lg bg-vault-200/40 dark:bg-vault-800/40 border border-vault-200/60 dark:border-vault-700/40">
        <button
          type="button"
          onClick={() => editor.chain().focus().toggleBold().run()}
          className={btnClass(editor.isActive('bold'))}
          title="Bold (Ctrl+B)"
        >
          <Bold size={14} />
        </button>
        <button
          type="button"
          onClick={() => editor.chain().focus().toggleItalic().run()}
          className={btnClass(editor.isActive('italic'))}
          title="Italic (Ctrl+I)"
        >
          <Italic size={14} />
        </button>
        <button
          type="button"
          onClick={() => editor.chain().focus().toggleStrike().run()}
          className={btnClass(editor.isActive('strike'))}
          title="Strikethrough"
        >
          <Strikethrough size={14} />
        </button>
        <button
          type="button"
          onClick={() => editor.chain().focus().toggleHighlight().run()}
          className={btnClass(editor.isActive('highlight'))}
          title="Highlight Text"
        >
          <Highlighter size={14} />
        </button>
        <button
          type="button"
          onClick={() => editor.chain().focus().toggleCode().run()}
          className={btnClass(editor.isActive('code'))}
          title="Inline Code"
        >
          <Code size={14} />
        </button>
      </div>

      <div className="w-[1px] h-4 bg-vault-200 dark:bg-vault-800 mx-1" />

      {/* Lists & Tasks Group */}
      <div className="flex items-center gap-0.5 p-0.5 rounded-lg bg-vault-200/40 dark:bg-vault-800/40 border border-vault-200/60 dark:border-vault-700/40">
        <button
          type="button"
          onClick={() => editor.chain().focus().toggleBulletList().run()}
          className={btnClass(editor.isActive('bulletList'))}
          title="Bullet List"
        >
          <List size={14} />
        </button>
        <button
          type="button"
          onClick={() => editor.chain().focus().toggleOrderedList().run()}
          className={btnClass(editor.isActive('orderedList'))}
          title="Numbered List"
        >
          <ListOrdered size={14} />
        </button>
        <button
          type="button"
          onClick={() => editor.chain().focus().toggleTaskList().run()}
          className={btnClass(editor.isActive('taskList'))}
          title="Checklist"
        >
          <CheckSquare size={14} />
        </button>
      </div>

      <div className="w-[1px] h-4 bg-vault-200 dark:bg-vault-800 mx-1" />

      {/* Quotes & Blocks */}
      <div className="flex items-center gap-0.5">
        <button
          type="button"
          onClick={() => editor.chain().focus().toggleBlockquote().run()}
          className={btnClass(editor.isActive('blockquote'))}
          title="Blockquote"
        >
          <Quote size={14} />
        </button>
        <button
          type="button"
          onClick={() => editor.chain().focus().toggleCodeBlock({ language: 'python' }).run()}
          className={btnClass(editor.isActive('codeBlock'))}
          title="Code Block (Python auto-highlighted)"
        >
          <FileCode size={14} />
        </button>
      </div>

      <div className="w-[1px] h-4 bg-vault-200 dark:bg-vault-800 mx-1" />

      {/* Dividers Popover Menu */}
      <div className="relative" ref={dividerRef}>
        <button
          type="button"
          onClick={() => openAnchoredMenu(dividerRef.current, 192, 'divider')}
          className="flex items-center gap-1 px-2 py-1.5 rounded-lg text-vault-600 dark:text-vault-300 hover:bg-vault-100 dark:hover:bg-vault-800/80 transition-colors"
          title="Insert Section Divider"
        >
          <Minus size={14} />
          <span className="text-[11px] font-medium hidden sm:inline">Divider</span>
          <ChevronDown size={10} className="text-vault-400" />
        </button>

        {dividerMenuOpen && createPortal(
          <div
            ref={dividerPortalRef}
            style={{ top: menuPos.top, left: menuPos.left }}
            className="fixed w-48 bg-white dark:bg-[#151722] border border-vault-200 dark:border-vault-700 rounded-xl shadow-2xl p-1.5 z-[9999] text-xs space-y-1 animate-scale-in"
          >
            <button
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                insertDivider('solid');
              }}
              className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg hover:bg-vault-100 dark:hover:bg-vault-800 text-left text-vault-800 dark:text-vault-200 cursor-pointer"
            >
              <span>Solid Line</span>
              <span className="w-10 h-[3px] rounded-full bg-[var(--accent-primary)]" />
            </button>
            <button
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                insertDivider('dashed');
              }}
              className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg hover:bg-vault-100 dark:hover:bg-vault-800 text-left text-vault-800 dark:text-vault-200 cursor-pointer"
            >
              <span>Dashed Line</span>
              <span className="w-10 border-t-2 border-dashed border-[var(--accent-primary)]" />
            </button>
            <button
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                insertDivider('dotted');
              }}
              className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg hover:bg-vault-100 dark:hover:bg-vault-800 text-left text-vault-800 dark:text-vault-200 cursor-pointer"
            >
              <span>Dotted Line</span>
              <span className="w-10 border-t-[3px] border-dotted border-[var(--accent-primary)]" />
            </button>
            <button
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                insertDivider('block');
              }}
              className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg hover:bg-vault-100 dark:hover:bg-vault-800 text-left text-vault-800 dark:text-vault-200 cursor-pointer"
            >
              <span>Accent Ribbon</span>
              <span className="w-10 h-2 rounded-full bg-gradient-to-r from-[var(--accent-primary)] to-[var(--accent-secondary)]" />
            </button>
          </div>,
          document.body
        )}
      </div>

      <div className="w-[1px] h-4 bg-vault-200 dark:bg-vault-800 mx-1" />

      {/* Note Background Pattern Popover */}
      {onChangeCanvasBg && (
        <div className="relative" ref={bgRef}>
          <button
            type="button"
            onClick={() => openAnchoredMenu(bgRef.current, 208, 'bg')}
            className="flex items-center gap-1 px-2 py-1.5 rounded-lg text-vault-600 dark:text-vault-300 hover:bg-vault-100 dark:hover:bg-vault-800/80 transition-colors"
            title="Note Canvas Pattern Background"
          >
            <Layers size={14} className="text-[var(--accent-primary)]" />
            <span className="text-[11px] font-medium hidden sm:inline">Background</span>
            <ChevronDown size={10} className="text-vault-400" />
          </button>

          {bgMenuOpen && createPortal(
            <div
              ref={bgPortalRef}
              style={{ top: menuPos.top, left: menuPos.left }}
              className="fixed w-52 bg-white dark:bg-[#151722] border border-vault-200 dark:border-vault-700 rounded-xl shadow-2xl p-1.5 z-[9999] text-xs space-y-1 animate-scale-in"
            >
              <div className="px-2.5 py-1 text-[10px] font-bold text-vault-400 uppercase tracking-wider">
                Note Background
              </div>
              {bgOptions.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    onChangeCanvasBg(opt.id);
                    setBgMenuOpen(false);
                  }}
                  className={`w-full flex items-center justify-between px-2.5 py-2 rounded-lg text-left transition-colors cursor-pointer ${
                    canvasBg === opt.id
                      ? 'bg-[var(--accent-muted)] text-[var(--accent-primary)] font-semibold'
                      : 'text-vault-700 dark:text-vault-200 hover:bg-vault-100 dark:hover:bg-vault-800'
                  }`}
                >
                  <div>
                    <div className="text-xs font-medium">{opt.label}</div>
                    <div className="text-[10px] text-vault-400">{opt.hint}</div>
                  </div>
                  {canvasBg === opt.id && <span className="text-xs font-bold text-[var(--accent-primary)]">✓</span>}
                </button>
              ))}
            </div>,
            document.body
          )}
        </div>
      )}

      <div className="w-[1px] h-4 bg-vault-200 dark:bg-vault-800 mx-1" />

      {/* Tables & Media */}
      <div className="flex items-center gap-0.5">
        <button
          type="button"
          onClick={() =>
            editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()
          }
          className={btnClass(editor.isActive('table'))}
          title="Insert Table"
        >
          <TableIcon size={14} />
        </button>

        {editor.isActive('table') && (
          <div className="flex items-center gap-1 bg-vault-100 dark:bg-vault-800 px-1.5 py-0.5 rounded-lg border border-vault-200 dark:border-vault-700">
            <button
              type="button"
              onClick={() => editor.chain().focus().addRowAfter().run()}
              className="px-1.5 py-0.5 text-[10px] font-medium text-vault-600 dark:text-vault-400 hover:text-white hover:bg-vault-700 rounded transition-colors"
            >
              +Row
            </button>
            <button
              type="button"
              onClick={() => editor.chain().focus().addColumnAfter().run()}
              className="px-1.5 py-0.5 text-[10px] font-medium text-vault-600 dark:text-vault-400 hover:text-white hover:bg-vault-700 rounded transition-colors"
            >
              +Col
            </button>
            <button
              type="button"
              onClick={() => editor.chain().focus().deleteTable().run()}
              className="p-1 hover:text-red-400 text-vault-400 rounded transition-colors"
              title="Delete Table"
            >
              <Trash2 size={12} />
            </button>
          </div>
        )}

        <button
          type="button"
          onClick={onInsertLink}
          className={btnClass(false)}
          title="Insert [[Wikilink]]"
        >
          <Link size={14} />
        </button>
        <button
          type="button"
          onClick={onInsertImage}
          className={btnClass(false)}
          title="Insert / Upload Image"
        >
          <ImageIcon size={14} />
        </button>
      </div>
    </div>
  );
};
