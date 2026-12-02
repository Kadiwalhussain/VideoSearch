import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { CalendarDays, Sun, Sunrise, CalendarRange, X } from "lucide-react";
import { startOfDay } from "../lib/vaultSelectors";

interface Choice {
  label: string;
  sub: string;
  icon: typeof Sun;
  ms: number;
}

function buildChoices(): Choice[] {
  const today = startOfDay();
  const addDays = (n: number) => { const d = new Date(today); d.setDate(d.getDate() + n); return d.getTime(); };
  const d = new Date(today);
  const dow = d.getDay(); // 0 Sun … 6 Sat
  const daysToSat = (6 - dow + 7) % 7 || 7; // upcoming Saturday
  const daysToMon = (8 - dow) % 7 || 7; // next Monday
  return [
    { label: "Today", sub: fmt(today), icon: Sun, ms: today },
    { label: "Tomorrow", sub: fmt(addDays(1)), icon: Sunrise, ms: addDays(1) },
    {
      label: "This weekend",
      sub: fmt(addDays(daysToSat)),
      icon: CalendarRange,
      ms: addDays(daysToSat),
    },
    {
      label: "Next week",
      sub: fmt(addDays(daysToMon)),
      icon: CalendarDays,
      ms: addDays(daysToMon),
    },
  ];
}

function fmt(ms: number): string {
  return new Date(ms).toLocaleDateString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
  });
}

function toDateInput(ms: number): string {
  const d = new Date(ms);
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${m}-${day}`;
}

export function SchedulePicker({
  anchor,
  current,
  onPick,
  onClose,
  title = "When will you watch this?",
}: {
  anchor: DOMRect | null;
  current?: number | null;
  onPick: (dayMs: number | null) => void;
  onClose: () => void;
  title?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ top: -9999, left: -9999 });
  const choices = buildChoices();

  useLayoutEffect(() => {
    if (!anchor || !ref.current) return;
    const el = ref.current.getBoundingClientRect();
    const gap = 8;
    let top = anchor.bottom + gap;
    let left = anchor.left;
    if (left + el.width > window.innerWidth - 12)
      left = window.innerWidth - el.width - 12;
    if (top + el.height > window.innerHeight - 12)
      top = Math.max(12, anchor.top - el.height - gap);
    setPos({ top: Math.max(12, top), left: Math.max(12, left) });
  }, [anchor]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("mousedown", onDown);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousedown", onDown);
    };
  }, [onClose]);

  const todayStart = startOfDay();

  return createPortal(
    <div
      ref={ref}
      className="sched-pop"
      style={{ top: pos.top, left: pos.left }}
      role="dialog"
      aria-label={title}
    >
      <div className="sched-pop-head">
        <span>{title}</span>
        <button className="icon-btn" onClick={onClose} aria-label="Close">
          <X size={15} />
        </button>
      </div>
      <div className="sched-pop-grid">
        {choices.map((c) => {
          const active = current != null && startOfDay(current) === c.ms;
          return (
            <button
              key={c.label}
              className={`sched-choice${active ? " is-on" : ""}`}
              onClick={() => onPick(c.ms)}
            >
              <c.icon size={16} />
              <b>{c.label}</b>
              <em>{c.sub}</em>
            </button>
          );
        })}
      </div>
      <label className="sched-date">
        <span>Pick a date</span>
        <input
          type="date"
          min={toDateInput(todayStart)}
          defaultValue={current ? toDateInput(current) : ""}
          onChange={(e) => {
            if (!e.target.value) return;
            const [y, m, d] = e.target.value.split("-").map(Number);
            onPick(new Date(y, m - 1, d, 0, 0, 0, 0).getTime());
          }}
        />
      </label>
      {current != null && (
        <button className="sched-clear" onClick={() => onPick(null)}>
          Remove from schedule
        </button>
      )}
    </div>,
    document.body
  );
}
