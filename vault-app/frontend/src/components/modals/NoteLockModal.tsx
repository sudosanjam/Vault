import React, { useState } from 'react';
import { Clock, KeyRound, Lock, ShieldAlert, ShieldCheck, Unlock } from 'lucide-react';
import { useVault } from '../../state/VaultContext';
import { evaluatePasswordStrength } from '../../utils/crypto';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';

interface NoteLockModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export const NoteLockModal: React.FC<NoteLockModalProps> = ({ isOpen, onClose }) => {
  const {
    activeNote,
    isNoteLocked,
    isNoteUnlockedInSession,
    lockNoteWithPassword,
    removeNotePassword,
    relockNoteInSession,
    relockAllNotes,
    autoRelockMinutes,
    setAutoRelockMinutes,
  } = useVault();

  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  if (!isOpen || !activeNote) return null;

  const locked = isNoteLocked(activeNote);
  const isUnlocked = isNoteUnlockedInSession(activeNote.metadata.id);
  const strength = evaluatePasswordStrength(password);

  const handleSetLock = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!password) {
      setError('Password cannot be empty.');
      return;
    }
    if (!strength.valid) {
      setError(strength.message);
      return;
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    setIsSubmitting(true);
    try {
      await lockNoteWithPassword(activeNote.metadata.id, password);
      setPassword('');
      setConfirmPassword('');
      onClose();
    } catch (err: any) {
      setError(err.message || 'Failed to lock note');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleRemoveLock = async () => {
    if (!window.confirm('Remove password protection from this note? Anyone with access to this vault will be able to read it in plaintext.')) {
      return;
    }

    setIsSubmitting(true);
    setError(null);
    try {
      await removeNotePassword(activeNote.metadata.id);
      onClose();
    } catch (err: any) {
      setError(err.message || 'Failed to remove password');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleRelockNow = async () => {
    await relockNoteInSession(activeNote.metadata.id);
    onClose();
  };

  return (
    <Dialog isOpen={isOpen} onClose={onClose} title="Note Security & Password Lock" maxWidth="md">
      <div className="space-y-4 text-xs">
        {locked ? (
          <div className="space-y-4">
            <div className="p-3 bg-amber-500/10 border border-amber-500/30 rounded-lg text-amber-600 dark:text-amber-400 flex items-start gap-2.5">
              {isUnlocked ? (
                <ShieldCheck size={16} className="shrink-0 mt-0.5 text-emerald-400" />
              ) : (
                <Lock size={16} className="shrink-0 mt-0.5" />
              )}
              <div>
                <p className="font-semibold text-sm">
                  {isUnlocked ? 'Protected Note (Unlocked in Session)' : 'Protected Note (Locked)'}
                </p>
                <p className="mt-1 text-[11px] opacity-90">
                  {isUnlocked
                    ? 'A non-extractable AES-256-GCM session key is active in memory. Re-lock when finished or remove password protection.'
                    : 'This note is encrypted on disk with AES-256-GCM (PBKDF2-SHA256). Unlock it in the editor to view or manage.'}
                </p>
              </div>
            </div>

            {error && (
              <div className="p-2.5 bg-red-500/10 border border-red-500/30 rounded text-red-500 text-xs flex items-center gap-2">
                <ShieldAlert size={14} />
                <span>{error}</span>
              </div>
            )}

            {isUnlocked && (
              <div className="space-y-3 pt-1">
                <div className="flex gap-2">
                  <Button
                    variant="primary"
                    className="flex-1 flex items-center justify-center gap-1.5"
                    onClick={handleRelockNow}
                  >
                    <Lock size={14} /> Re-lock Note Now
                  </Button>
                  <Button
                    variant="danger"
                    className="flex-1 flex items-center justify-center gap-1.5"
                    onClick={handleRemoveLock}
                    disabled={isSubmitting}
                  >
                    <Unlock size={14} /> Remove Password
                  </Button>
                </div>
                <button
                  type="button"
                  onClick={async () => {
                    await relockAllNotes();
                    onClose();
                  }}
                  className="w-full py-1.5 text-[11px] text-vault-400 hover:text-vault-200 underline"
                >
                  Lock All Unlocked Notes in Session
                </button>
              </div>
            )}
          </div>
        ) : (
          <form onSubmit={handleSetLock} className="space-y-3">
            <div className="p-3 bg-indigo-500/10 border border-indigo-500/30 rounded-lg text-indigo-600 dark:text-indigo-400 flex items-start gap-2.5">
              <KeyRound size={16} className="shrink-0 mt-0.5" />
              <div>
                <p className="font-semibold text-sm">Lock "{activeNote.metadata.title}"</p>
                <p className="mt-1 text-[11px] opacity-90">
                  Encrypts the note body client-side with AES-256-GCM (PBKDF2-SHA256, 600,000 iterations).
                  Title, tags, and graph links remain visible for navigation.
                </p>
                <p className="mt-1 text-[11px] font-semibold text-amber-400">
                  Warning: If you lose this password, the note body cannot be recovered.
                </p>
              </div>
            </div>

            {error && (
              <div className="p-2.5 bg-red-500/10 border border-red-500/30 rounded text-red-500 text-xs flex items-center gap-2">
                <ShieldAlert size={14} />
                <span>{error}</span>
              </div>
            )}

            <div>
              <label className="block text-vault-700 dark:text-vault-300 font-medium mb-1">
                Passphrase (min. 10 characters)
              </label>
              <input
                type="password"
                value={password}
                onChange={e => setPassword(e.target.value)}
                placeholder="Enter a strong passphrase..."
                className="w-full px-3 py-1.5 text-xs bg-white dark:bg-vault-900 border border-vault-200 dark:border-vault-700 rounded-lg text-vault-900 dark:text-vault-100 focus:outline-none focus:ring-1 focus:ring-indigo-500"
                autoFocus
              />
              {password.length > 0 && (
                <div className="mt-1.5 flex items-center justify-between text-[11px]">
                  <span
                    className={
                      strength.score === 'strong'
                        ? 'text-emerald-400 font-semibold'
                        : strength.score === 'fair'
                          ? 'text-amber-400 font-semibold'
                          : 'text-red-400 font-semibold'
                    }
                  >
                    Strength: {strength.score.toUpperCase()}
                  </span>
                  <span className="text-vault-400">{strength.message}</span>
                </div>
              )}
            </div>

            <div>
              <label className="block text-vault-700 dark:text-vault-300 font-medium mb-1">
                Confirm Passphrase
              </label>
              <input
                type="password"
                value={confirmPassword}
                onChange={e => setConfirmPassword(e.target.value)}
                placeholder="Confirm passphrase..."
                className="w-full px-3 py-1.5 text-xs bg-white dark:bg-vault-900 border border-vault-200 dark:border-vault-700 rounded-lg text-vault-900 dark:text-vault-100 focus:outline-none focus:ring-1 focus:ring-indigo-500"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-vault-200 dark:border-vault-800">
              <Button type="button" variant="ghost" onClick={onClose}>
                Cancel
              </Button>
              <Button type="submit" variant="primary" disabled={isSubmitting || !strength.valid}>
                <Lock size={13} className="mr-1" />
                {isSubmitting ? 'Encrypting & Saving...' : 'Lock Note'}
              </Button>
            </div>
          </form>
        )}

        {/* Inactivity Auto-Relock Setting */}
        <div className="pt-3 border-t border-vault-200 dark:border-vault-800 flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-vault-400">
            <Clock size={13} />
            <span>Auto-relock unlocked notes after inactivity:</span>
          </div>
          <select
            value={autoRelockMinutes}
            onChange={e => setAutoRelockMinutes(Number(e.target.value))}
            className="bg-vault-100 dark:bg-vault-800 border border-vault-200 dark:border-vault-700 rounded-lg px-2 py-1 text-xs text-vault-900 dark:text-vault-100"
          >
            <option value={5}>5 minutes</option>
            <option value={15}>15 minutes</option>
            <option value={30}>30 minutes</option>
            <option value={0}>Off</option>
          </select>
        </div>
      </div>
    </Dialog>
  );
};
