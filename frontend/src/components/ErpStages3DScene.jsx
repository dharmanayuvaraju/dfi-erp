import { useMemo, useState } from 'react';
import { hasModeAccess } from '../../../backend/services/accessControlService';
import AnimatedWorkflowCanvas from './AnimatedWorkflowCanvas';

const ERP_STAGE_DIVISIONS = [
  {
    id: 'stage-1',
    stepRange: 'Stage 1',
    title: 'Procurement',
    accent: '#6366f1',
    centerX: -11.4,
    spanW: 3.1,
    camX: -9.6,
    camZ: 10.2,
    nodes: [
      {
        key: 'procurement',
        label: 'PO',
        sub: 'Purchase',
        note: 'Creates PO-xxxx',
        requiredMode: 'Procurement',
        x: -11.4,
        y: 0.42,
        z: 0.15,
        shape: 'box',
      },
    ],
  },
  {
    id: 'stage-2',
    stepRange: 'Stage 2',
    title: 'Warehouse & Quality',
    accent: '#10b981',
    centerX: -4.8,
    spanW: 8.2,
    camX: -4.8,
    camZ: 11.2,
    nodes: [
      {
        key: 'grn',
        label: 'GRN',
        sub: 'Stores',
        note: 'GRN ≠ Stock',
        requiredMode: 'GRN',
        x: -7.75,
        y: 0.25,
        z: -0.2,
        shape: 'octa',
      },
      {
        key: 'iqc',
        label: 'IQC',
        sub: 'Quality',
        note: 'IQC ≠ Stock',
        requiredMode: 'IQC',
        x: -4.8,
        y: 0.82,
        z: 0.3,
        shape: 'dodeca',
      },
      {
        key: 'raw-stock',
        label: 'Raw Inward',
        sub: 'Stores',
        note: '+ Raw Stock',
        requiredMode: ['Raw Material', 'Stock'],
        x: -1.85,
        y: 0.25,
        z: -0.15,
        shape: 'cylinder',
      },
    ],
  },
  {
    id: 'stage-3',
    stepRange: 'Stage 3',
    title: 'Production Floor',
    accent: '#8b5cf6',
    centerX: 4.8,
    spanW: 8.2,
    camX: 4.8,
    camZ: 11.2,
    nodes: [
      {
        key: 'production',
        label: 'WO / MR',
        sub: 'Production',
        note: 'BOM demand',
        requiredMode: ['MR Work Order', 'Material Request'],
        x: 1.85,
        y: 0.25,
        z: 0.2,
        shape: 'icosa',
      },
      {
        key: 'material-issue',
        label: 'Issue',
        sub: 'Stores',
        note: '- Raw Stock',
        requiredMode: 'MR Fulfilment',
        x: 4.8,
        y: 0.82,
        z: -0.2,
        shape: 'torus',
      },
      {
        key: 'finished-goods',
        label: 'FG Inward',
        sub: 'Production',
        note: '+ FG Stock',
        requiredMode: 'Finished Goods',
        x: 7.75,
        y: 0.25,
        z: 0.15,
        shape: 'box',
      },
    ],
  },
  {
    id: 'stage-4',
    stepRange: 'Stage 4',
    title: 'Dispatch & Delivery',
    accent: '#f43f5e',
    centerX: 11.4,
    spanW: 3.1,
    camX: 9.6,
    camZ: 10.2,
    nodes: [
      {
        key: 'dispatch',
        label: 'GDN',
        sub: 'Dispatch',
        note: '- FG Stock',
        requiredMode: ['Sales Dispatch', 'GDN', 'Order Allocation'],
        x: 11.4,
        y: 0.42,
        z: 0.0,
        shape: 'cone',
      },
    ],
  },
];

export default function ErpStages3DScene({ profile, role, onNavigate }) {
  const [focusedStage, setFocusedStage] = useState('all');
  const [hoveredKey, setHoveredKey] = useState(null);

  const flatNodes = useMemo(
    () =>
      ERP_STAGE_DIVISIONS.flatMap((stage) =>
        stage.nodes.map((node) => ({
          ...node,
          stageId: stage.id,
          accent: stage.accent,
          isMine: hasModeAccess(profile || { role }, node.requiredMode),
        }))
      ),
    [profile, role]
  );

  return (
    <div className="stages-3d-shell">
      <div className="stages-3d-controls">
        <div className="stage-filter-pills" role="tablist" aria-label="Focus ERP Stage">
          <button
            type="button"
            className={`stage-pill ${focusedStage === 'all' ? 'active' : ''}`}
            onClick={() => setFocusedStage('all')}
          >
            All 4 Stages
          </button>
          {ERP_STAGE_DIVISIONS.map((stage) => (
            <button
              key={stage.id}
              type="button"
              className={`stage-pill ${focusedStage === stage.id ? 'active' : ''}`}
              style={{ '--stage-accent': stage.accent }}
              onClick={() => setFocusedStage(stage.id)}
            >
              <span className="stage-pill-dot" />
              {stage.stepRange}: {stage.title}
            </button>
          ))}
        </div>
      </div>

      <AnimatedWorkflowCanvas
        stageDivisions={ERP_STAGE_DIVISIONS}
        flatNodes={flatNodes}
        role={role}
        focusedStage={focusedStage}
        hoveredKey={hoveredKey}
        setHoveredKey={setHoveredKey}
        onNavigate={onNavigate}
      />

      <div className="stage-lanes-grid">
        {ERP_STAGE_DIVISIONS.map((stage) => {
          const isFocused = focusedStage === 'all' || focusedStage === stage.id;
          return (
            <div
              key={stage.id}
              className={`stage-lane-card ${isFocused ? '' : 'stage-lane-dimmed'}`}
              style={{ '--stage-accent': stage.accent }}
            >
              <div className="stage-lane-header">
                <span className="stage-lane-tag">{stage.stepRange}</span>
                <strong>{stage.title}</strong>
              </div>
              <div className="stage-lane-nodes">
                {stage.nodes.map((node) => {
                  const mine = hasModeAccess(profile || { role }, node.requiredMode);
                  const activeHover = hoveredKey === node.key;
                  return (
                    <button
                      key={node.key}
                      type="button"
                      className={`flow-node floating-stage-node ${mine ? 'flow-node-active' : ''} ${
                        activeHover ? 'floating-stage-hover' : ''
                      }`}
                      onMouseEnter={() => setHoveredKey(node.key)}
                      onMouseLeave={() => setHoveredKey(null)}
                      onClick={() => onNavigate(node.key)}
                    >
                      <span className="flow-node-label">{node.label}</span>
                      <span className="flow-node-sub">{node.sub}</span>
                      <span className="flow-node-note">{node.note}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
