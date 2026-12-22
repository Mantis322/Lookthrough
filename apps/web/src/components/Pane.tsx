import type { Snapshot } from "@lookthrough/core";
import { useEffect, useMemo, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { formatMoney, type Currency } from "../lib/amount";
import { OwnersTable } from "./OwnersTable";
import { blockName, kindWord, type Names } from "./names";
import { autoOpens, buildBlocks, placeBlocks, reached, spreadLabels, sumAmounts, type Block, type Placed } from "./paneModel";
import { Address } from "./bits";

const LABEL = 58;
/** share of a column taken by its bar; the stylesheet uses the same figure */
const BAR = 0.4;
const columnTitle = ["What the ledger shows", "Behind those contracts", "One level deeper"];

export interface PaneProps {
  snapshot: Snapshot;
  amounts: Map<string, bigint>;
  currency: Currency;
  names?: Names;
  /** false where the page already shows the owners table */
  table?: boolean;
  /** text set beside the totals, which makes the pane the opening of a page */
  intro?: ReactNode;
  /** turns true when the pane should look through by itself */
  autoOpen?: boolean;
}

export function Pane({ snapshot, amounts, currency, names = {}, table = true, intro, autoOpen = false }: PaneProps) {
  const blocks = useMemo(() => buildBlocks(snapshot, amounts), [snapshot, amounts]);
  const placed = useMemo(() => (blocks.length ? placeBlocks(blocks) : []), [blocks]);
  const depth = placed.reduce((max, p) => Math.max(max, p.depth), 0);
  const columns = Math.max(depth + 1, 2);
  const max = depth * 100;
  const [position, setPosition] = useState(0);
  const [selected, setSelected] = useState<Block>();
  const [pointed, setPointed] = useState<Block>();
  const frame = useRef(0);
  const chart = useRef<HTMLDivElement>(null);
  const revealed = Math.min(depth, Math.floor(position / 100 + 0.5));
  const total = sumAmounts(blocks);
  const owned = reached(blocks, revealed);
  const open = position >= max && max > 0;

  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  const stop = () => cancelAnimationFrame(frame.current);
  const wasOpened = useRef(false);
  if (open) wasOpened.current = true;
  useEffect(() => {
    if (autoOpens(autoOpen, wasOpened.current) && max > 0) slideTo(max);
  }, [autoOpen, max]);

  function slideTo(target: number) {
    stop();
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return setPosition(target);
    const from = position;
    const start = performance.now();
    const duration = 450 * Math.max(1, Math.abs(target - from) / 100);
    const step = (now: number) => {
      const t = Math.min(1, (now - start) / duration);
      setPosition(from + (target - from) * (t * t * (3 - 2 * t)));
      if (t < 1) frame.current = requestAnimationFrame(step);
    };
    frame.current = requestAnimationFrame(step);
  }

  function drag(event: PointerEvent) {
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
    const box = chart.current!.getBoundingClientRect();
    const column = box.width / columns;
    setPosition(Math.min(max, Math.max(0, ((event.clientX - box.left) / column - 1) * 100)));
  }

  if (!blocks.length) return <p className="quiet">This snapshot has no owners to draw.</p>;

  const leaves = placed.filter((p) => !p.block.children.length).length;
  const height = Math.min(720, Math.max(intro ? 260 : 320, leaves * 66));
  // the owners a pointed-at or focused contract opens into
  const lit = new Set(pointed?.children.map((c) => c.key));
  const share = (amount: bigint) => `${Number((amount * 1000n) / total) / 10}%`;
  return (
    <figure className="pane">
      <div className={intro ? "pane-top pane-hero" : "pane-top"}>
        {intro && <div>{intro}</div>}
        <div>
          <div className="pane-totals" aria-live="polite">
            <p>
              Reaches owners <strong>{formatMoney(owned, currency)}</strong>
            </p>
            <p>
              Stuck in contracts <strong>{formatMoney(total - owned, currency)}</strong>
            </p>
          </div>

          {max > 0 && (
            <div className="pane-controls" style={{ ["--columns" as string]: columns }}>
              <input
                type="range"
                min={0}
                max={max}
                value={Math.round(position)}
                aria-label="Glass pane position"
                aria-valuetext={revealed === 0 ? "Closed: only the ledger's holders are visible" : `${revealed} of ${depth} levels visible`}
                onChange={(e) => {
                  stop();
                  setPosition(Number(e.target.value));
                }}
              />
              <button type="button" className="button" onClick={() => slideTo(open ? 0 : max)}>
                {open ? "Cover it again" : "Look through"}
              </button>
            </div>
          )}
        </div>
      </div>

      <div className="pane-wide">
        <div className="pane-heads" style={{ gridTemplateColumns: `repeat(${columns}, 1fr)` }} aria-hidden="true">
          {Array.from({ length: columns }, (_, i) => (
            <span key={i}>{columnTitle[Math.min(i, columnTitle.length - 1)]}</span>
          ))}
        </div>
        <div className="pane-chart" ref={chart} style={{ height }}>
          {placed
            .filter((p) => p.block.children.length > 0)
            .map((p) => (
              // a contract's owners fill exactly its height, so this is the contract opening up
              <div
                key={p.block.key}
                className={`band kind-${p.block.kind}`}
                style={{ left: `${((p.depth + BAR) / columns) * 100}%`, width: `${((1 - BAR) / columns) * 100}%`, top: p.top * height, height: Math.max(1, p.height * height - 2) }}
              />
            ))}
          {Array.from({ length: columns }, (_, column) => (
            <Column
              key={column}
              items={placed.filter((p) => p.depth === column)}
              left={column / columns}
              width={1 / columns}
              height={height}
              hidden={column > revealed}
              currency={currency}
              names={names}
              onSelect={setSelected}
              lit={lit}
              onPoint={setPointed}
            />
          ))}
          {max > 0 && !open && (
            <div
              className="glass"
              style={{ left: `${((1 + position / 100) / columns) * 100}%`, right: `${(1 - (depth + 1) / columns) * 100}%` }}
              onPointerDown={(e) => {
                stop();
                e.currentTarget.setPointerCapture(e.pointerId);
              }}
              onPointerMove={drag}
              aria-hidden="true"
            >
              <span className="grip" />
              <p>Covered by the pane</p>
            </div>
          )}
        </div>
      </div>

      <ul className="pane-list">
        <Nested blocks={blocks} depth={0} revealed={revealed} currency={currency} names={names} />
      </ul>

      <div className="pane-detail">
        {selected ? (
          <>
            <strong>{blockName(selected, names)}</strong>
            <span>
              {kindWord[selected.kind]}, {formatMoney(selected.amount, currency)}, {share(selected.amount)} of the payout
              {selected.children.length > 0 && `, held for ${countOwners(selected)} owners`}
            </span>
            {selected.address && <Address value={selected.address} keep={8} />}
          </>
        ) : (
          <span className="quiet">Select a block to see its address and share.</span>
        )}
      </div>

      {table && (
        <details className="pane-table">
          <summary>Show as a table</summary>
          <OwnersTable snapshot={snapshot} amounts={amounts} currency={currency} names={names} />
        </details>
      )}
    </figure>
  );
}

const countOwners = (block: Block): number =>
  block.children.length ? block.children.reduce((sum, b) => sum + countOwners(b), 0) : block.count;

interface ColumnProps {
  items: Placed[];
  left: number;
  width: number;
  height: number;
  hidden: boolean;
  currency: Currency;
  names: Names;
  onSelect(block: Block): void;
  lit: Set<string>;
  onPoint(block?: Block): void;
}

function Column({ items, left, width, height, hidden, currency, names, onSelect, lit, onPoint }: ColumnProps) {
  const point = (block: Block) => {
    onSelect(block);
    onPoint(block);
  };
  const tops = spreadLabels(
    items.map((p) => (p.top + p.height / 2) * height - LABEL / 2),
    LABEL,
    height,
  );
  return (
    <div className="pane-column" style={{ left: `${left * 100}%`, width: `${width * 100}%` }} inert={hidden}>
      {items.map((p, i) => (
        <div key={p.block.key}>
          <div
            className={`bar kind-${p.block.kind}${lit.has(p.block.key) ? " lit" : ""}`}
            style={{ top: p.top * height, height: Math.max(1, p.height * height - 2) }}
            onPointerEnter={() => point(p.block)}
            onPointerLeave={() => onPoint()}
          />
          <button
            type="button"
            className="label"
            style={{ top: tops[i] }}
            onFocus={() => point(p.block)}
            onBlur={() => onPoint()}
            onPointerEnter={() => point(p.block)}
            onPointerLeave={() => onPoint()}
            onClick={() => point(p.block)}
          >
            {p.block.kind === "wallet" && !names[p.block.address] && <span>{p.block.role}</span>}
            <span>{blockName(p.block, names)}</span>
            <strong>{formatMoney(p.block.amount, currency)}</strong>
          </button>
        </div>
      ))}
    </div>
  );
}

function Nested({ blocks, depth, revealed, currency, names }: { blocks: Block[]; depth: number; revealed: number; currency: Currency; names: Names }) {
  return blocks.map((block) => (
    <li key={block.key}>
      <div className={`row kind-${block.kind}`}>
        <span>
          {block.kind === "wallet" && !names[block.address] && `${block.role} `}
          {blockName(block, names)}
        </span>
        <strong>{formatMoney(block.amount, currency)}</strong>
      </div>
      {block.children.length > 0 &&
        (depth < revealed ? (
          <ul>
            <Nested blocks={block.children} depth={depth + 1} revealed={revealed} currency={currency} names={names} />
          </ul>
        ) : (
          <p className="covered">Owners behind it are covered</p>
        ))}
    </li>
  ));
}
