import { useState } from 'react';
import type { FormEvent } from 'react';
import { BookOpen, Save } from 'lucide-react';
import { api, errorMessage } from '../api';
import { chinaToday } from '../format';
import { Btn, useToast } from './TerminalPrimitives';

/**
 * 嵌入看盘台右侧的“当日个股复盘速记”组件。
 * 交易者在盯盘时可直接为当前标的记下盘口观察，一键落库至 /api/notes。
 */
export function QuickNoteDrawer({ code, name }: { code: string; name?: string }) {
  const toast = useToast();
  const [body, setBody] = useState('');
  const [tags, setTags] = useState('盘口观察');
  const [saving, setSaving] = useState(false);

  const saveQuickNote = async (e: FormEvent) => {
    e.preventDefault();
    const content = body.trim();
    if (!content || saving) return;
    setSaving(true);
    try {
      const today = chinaToday();
      const tagList = tags
        .split(/[,，\s]+/)
        .map((t) => t.trim().replace(/^#+/, ''))
        .filter(Boolean)
        .slice(0, 6);
      await api('/api/notes', {
        method: 'POST',
        body: {
          date: today,
          code,
          title: `${name || code} 盘中速记 (${today})`,
          body: content,
          tags: tagList,
        },
      });
      setBody('');
      toast(`已保存 ${name || code} 的复盘速记`, 'success');
    } catch (err) {
      toast(`速记保存失败：${errorMessage(err)}`, 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={(e) => void saveQuickNote(e)} className="flex flex-1 flex-col p-3 gap-2 min-h-[180px]">
      <div className="flex items-center justify-between">
        <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-terminal-text">
          <BookOpen size={13} className="text-accent" />
          个股复盘速记
        </span>
        <a href="#/notes" className="text-[11px] text-terminal-muted hover:text-terminal-text">
          全部笔记 →
        </a>
      </div>
      <div className="text-[11px] text-terminal-muted truncate">
        关联标的：<span className="num text-terminal-text-2">{code}</span> {name || ''}
      </div>
      <textarea
        value={body}
        onChange={(e) => setBody(e.target.value)}
        placeholder="记录盘口承接、均线支撑、买卖逻辑或明日观察点…"
        className="t-input flex-1 resize-none min-h-[92px] text-[12px] leading-relaxed"
        maxLength={4000}
      />
      <div className="flex items-center gap-1.5">
        <input
          type="text"
          value={tags}
          onChange={(e) => setTags(e.target.value)}
          placeholder="标签，空格分隔"
          aria-label="速记标签"
          className="t-input flex-1 min-w-0 !py-1 text-[11px]"
        />
        <Btn type="submit" size="sm" variant="primary" loading={saving} disabled={!body.trim()}>
          <Save size={12} />保存
        </Btn>
      </div>
    </form>
  );
}
