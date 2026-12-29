import { ForgeButton, ForgeCheckbox } from "@forge/ui";
import { useEffect, useRef, useState } from "react";
import type { getMessages } from "../../i18n";
import { workflowLayers } from "./workflow-dag-layout";
import { wouldCycle, type TemplateBuilderNode } from "./workflow-builder";

export function BuilderGraph({ nodes, active, select, update, t }: {
  nodes: TemplateBuilderNode[];
  active: number;
  select: (index: number) => void;
  update: (index: number, patch: Partial<TemplateBuilderNode>) => void;
  t: ReturnType<typeof getMessages>;
}) {
  const selected = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    selected.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [active, nodes.length]);
  const dragging = useRef<number | null>(null);
  const [cycle, setCycle] = useState(false);
  const layers = workflowLayers({ nodes: nodes.map((node, i) => ({
    id: String(i), index: i, dependsOn: (node.parents ?? []).map(String)
  })) });
  const rows = Math.max(...layers.map(layer => layer.length));
  const positions = new Map(layers.flatMap((layer, column) => layer.map(({ index }, row) =>
    [index, { x: 12 + column * 164, y: 12 + (row + (rows - layer.length) / 2) * 66 }] as const)));

  function toggle(from: number, to: number) {
    const invalid = wouldCycle(nodes, from, to);
    setCycle(invalid);
    if (invalid) return;
    const parents = nodes[to]!.parents ?? [];
    update(to, { parents: parents.includes(from) ? parents.filter(i => i !== from) : [...parents, from] });
    select(to);
  }

  return <>
    <p>{t.graph.hint}</p>
    <div className="builder-map">
      <div style={{ width: layers.length * 164, height: rows * 66 + 6 }}>
        <svg width="100%" height="100%" aria-hidden="true">
          {nodes.flatMap((node, i) => node.parents?.map(parent => {
            const a = positions.get(parent)!;
            const b = positions.get(i)!;
            const mid = (a.x + 124 + b.x) / 2;
            return <path key={parent + "-" + i} fill="none" strokeWidth="1.6"
              stroke={i === active || parent === active ? "var(--forge-accent)" : "var(--forge-border-strong)"}
              d={`M${a.x + 124} ${a.y + 24} C${mid} ${a.y + 24} ${mid} ${b.y + 24} ${b.x} ${b.y + 24} m-6 -4 l6 4 -6 4`} />;
          }))}
        </svg>
        {nodes.map((node, i) => {
          const { x, y } = positions.get(i)!;
          return <ForgeButton key={i} type="button" draggable aria-pressed={active === i}
            ref={i === active ? selected : undefined}
            style={{ left: x, top: y, height: 48 }} onClick={() => { select(i); setCycle(false); }}
            onDragStart={event => {
              dragging.current = i;
              event.dataTransfer.setData("text/plain", node.id);
            }}
            onDragOver={event => event.preventDefault()}
            onDragEnd={() => { dragging.current = null; }}
            onDrop={event => {
              event.preventDefault();
              if (dragging.current !== null) toggle(dragging.current, i);
            }}>
            <span>{node.id || "#" + (i + 1)}<small>{t.templatePage.reviewModes[node.review ?? "model"]}</small></span>
          </ForgeButton>;
        })}
      </div>
    </div>
    {cycle && <p role="alert">{t.graph.cycle}</p>}
    {nodes.length > 1 && <div className="builder-parents">
      <strong>{t.graph.parents}</strong>
      {nodes.map((node, i) => i !== active && <label key={i} aria-disabled={wouldCycle(nodes, i, active)}>
        <ForgeCheckbox disabled={wouldCycle(nodes, i, active)}
          checked={nodes[active]!.parents?.includes(i) ?? false} onChange={() => toggle(i, active)} />
        {node.id || "#" + (i + 1)}
      </label>)}
    </div>}
  </>;
}
