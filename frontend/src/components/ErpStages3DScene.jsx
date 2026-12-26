import { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';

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
        roles: ['purchase', 'admin'],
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
        roles: ['stores', 'admin'],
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
        roles: ['quality', 'admin'],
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
        roles: ['stores', 'admin'],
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
        roles: ['production', 'admin'],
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
        roles: ['stores', 'admin'],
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
        roles: ['production', 'admin'],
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
        roles: ['dispatch', 'admin'],
        x: 11.4,
        y: 0.42,
        z: 0.0,
        shape: 'cone',
      },
    ],
  },
];

const DIVIDER_X_POSITIONS = [-9.35, 0.0, 9.35];

function createNodeGeometry(shape) {
  switch (shape) {
    case 'octa':
      return new THREE.OctahedronGeometry(0.46, 0);
    case 'dodeca':
      return new THREE.DodecahedronGeometry(0.44, 0);
    case 'cylinder':
      return new THREE.CylinderGeometry(0.36, 0.36, 0.72, 16);
    case 'icosa':
      return new THREE.IcosahedronGeometry(0.46, 0);
    case 'torus':
      return new THREE.TorusGeometry(0.34, 0.14, 14, 28);
    case 'cone':
      return new THREE.ConeGeometry(0.42, 0.82, 6);
    default:
      return new THREE.BoxGeometry(0.68, 0.68, 0.68);
  }
}

export default function ErpStages3DScene({ role, onNavigate }) {
  const mountRef = useRef(null);
  const labelRefs = useRef({});
  const onNavigateRef = useRef(onNavigate);
  const focusedStageRef = useRef('all');
  const hoveredKeyRef = useRef(null);

  const [focusedStage, setFocusedStage] = useState('all');
  const [hoveredKey, setHoveredKey] = useState(null);
  const [webglUnsupported, setWebglUnsupported] = useState(false);

  const flatNodes = useMemo(
    () =>
      ERP_STAGE_DIVISIONS.flatMap((stage) =>
        stage.nodes.map((node) => ({
          ...node,
          stageId: stage.id,
          stageTitle: stage.title,
          stepRange: stage.stepRange,
          accent: stage.accent,
        }))
      ),
    []
  );

  useEffect(() => {
    onNavigateRef.current = onNavigate;
  }, [onNavigate]);

  useEffect(() => {
    focusedStageRef.current = focusedStage;
  }, [focusedStage]);

  useEffect(() => {
    hoveredKeyRef.current = hoveredKey;
  }, [hoveredKey]);

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return undefined;

    let renderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
    } catch {
      queueMicrotask(() => setWebglUnsupported(true));
      return undefined;
    }

    const width = container.clientWidth || 720;
    const height = container.clientHeight || 325;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(width, height);
    container.appendChild(renderer.domElement);

    const tanHalfFov = Math.tan(THREE.MathUtils.degToRad(21));
    const initialAspect = width / height;
    const initialZ = Math.max(10.6, Math.min(22.0, 13.7 / (tanHalfFov * Math.max(initialAspect, 1.35))));

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(42, initialAspect, 0.1, 100);
    camera.position.set(0, 2.75, initialZ);
    camera.lookAt(0, 0.25, 0);

    // Lighting
    const ambient = new THREE.AmbientLight(0xffffff, 0.9);
    scene.add(ambient);

    const keyLight = new THREE.DirectionalLight(0xffffff, 1.4);
    keyLight.position.set(5, 10, 8);
    scene.add(keyLight);

    const rimLight = new THREE.PointLight(0x95d628, 2.0, 28);
    rimLight.position.set(-4, 4, 4);
    scene.add(rimLight);

    const coolLight = new THREE.PointLight(0x818cf8, 1.8, 28);
    coolLight.position.set(5, 3, 5);
    scene.add(coolLight);

    const disposables = { geometries: [], materials: [] };

    // Divided Stage Base Platforms + Glowing Stage Dividers
    const stageObjects = [];
    ERP_STAGE_DIVISIONS.forEach((stage) => {
      const padGeo = new THREE.BoxGeometry(stage.spanW, 0.14, 2.45);
      const padMat = new THREE.MeshStandardMaterial({
        color: new THREE.Color(stage.accent),
        transparent: true,
        opacity: 0.16,
        roughness: 0.35,
        metalness: 0.25,
      });
      const pad = new THREE.Mesh(padGeo, padMat);
      pad.position.set(stage.centerX, -0.58, 0);
      scene.add(pad);

      const borderGeo = new THREE.EdgesGeometry(padGeo);
      const borderMat = new THREE.LineBasicMaterial({
        color: new THREE.Color(stage.accent),
        transparent: true,
        opacity: 0.55,
      });
      const wireframe = new THREE.LineSegments(borderGeo, borderMat);
      pad.add(wireframe);

      disposables.geometries.push(padGeo, borderGeo);
      disposables.materials.push(padMat, borderMat);
      stageObjects.push({ stageId: stage.id, padMat, borderMat });
    });

    // Vertical luminous stage partition dividers
    const dividerGeo = new THREE.PlaneGeometry(0.035, 2.55);
    const dividerMat = new THREE.MeshBasicMaterial({
      color: 0x94a3b8,
      transparent: true,
      opacity: 0.38,
      side: THREE.DoubleSide,
    });
    disposables.geometries.push(dividerGeo);
    disposables.materials.push(dividerMat);

    DIVIDER_X_POSITIONS.forEach((divX) => {
      const beam = new THREE.Mesh(dividerGeo, dividerMat);
      beam.position.set(divX, 0.55, 0);
      beam.rotation.y = Math.PI / 2;
      scene.add(beam);

      const capGeo = new THREE.BoxGeometry(0.08, 0.08, 2.5);
      const capMat = new THREE.MeshBasicMaterial({
        color: 0x64748b,
        transparent: true,
        opacity: 0.5,
      });
      const cap = new THREE.Mesh(capGeo, capMat);
      cap.position.set(divX, -0.55, 0);
      scene.add(cap);
      disposables.geometries.push(capGeo);
      disposables.materials.push(capMat);
    });

    // Floating Stage Nodes
    const ringGeo = new THREE.TorusGeometry(0.62, 0.032, 12, 36);
    disposables.geometries.push(ringGeo);

    const nodeEntries = [];
    const hitTargets = [];

    flatNodes.forEach((node, index) => {
      const isMine = node.roles.includes(role);
      const geo = createNodeGeometry(node.shape);
      const baseColor = new THREE.Color(node.accent);
      const mat = new THREE.MeshStandardMaterial({
        color: baseColor,
        emissive: baseColor,
        emissiveIntensity: isMine ? 0.42 : 0.16,
        roughness: 0.28,
        metalness: 0.38,
      });

      const group = new THREE.Group();
      group.position.set(node.x, node.y, node.z);

      const mesh = new THREE.Mesh(geo, mat);
      mesh.userData = { nodeKey: node.key, stageId: node.stageId };
      group.add(mesh);

      const ringMat = new THREE.MeshBasicMaterial({
        color: isMine ? 0x95d628 : new THREE.Color(node.accent),
        transparent: true,
        opacity: isMine ? 0.88 : 0.32,
      });
      const ring = new THREE.Mesh(ringGeo, ringMat);
      ring.rotation.x = Math.PI / 2.4;
      group.add(ring);

      scene.add(group);

      disposables.geometries.push(geo);
      disposables.materials.push(mat, ringMat);

      hitTargets.push(mesh);
      nodeEntries.push({
        node,
        index,
        group,
        mesh,
        ring,
        mat,
        ringMat,
        isMine,
        baseY: node.y,
        phase: index * 0.85,
      });
    });

    // Curved Pipeline Spline + Floating Energy Pulses
    const curvePoints = flatNodes.map((n) => new THREE.Vector3(n.x, n.y, n.z));
    const flowCurve = new THREE.CatmullRomCurve3(curvePoints);
    const tubeGeo = new THREE.TubeGeometry(flowCurve, 96, 0.025, 8, false);
    const tubeMat = new THREE.MeshBasicMaterial({
      color: 0x818cf8,
      transparent: true,
      opacity: 0.38,
    });
    const tubeMesh = new THREE.Mesh(tubeGeo, tubeMat);
    scene.add(tubeMesh);
    disposables.geometries.push(tubeGeo);
    disposables.materials.push(tubeMat);

    const pulseGeo = new THREE.SphereGeometry(0.11, 14, 14);
    const pulseMat = new THREE.MeshBasicMaterial({ color: 0x95d628 });
    disposables.geometries.push(pulseGeo);
    disposables.materials.push(pulseMat);

    const pulses = [0, 0.25, 0.5, 0.75].map((offset) => {
      const s = new THREE.Mesh(pulseGeo, pulseMat);
      scene.add(s);
      return { mesh: s, offset };
    });

    // Subtle Ambient Floating Dust Particles
    const starCount = 90;
    const starPos = new Float32Array(starCount * 3);
    for (let i = 0; i < starCount; i += 1) {
      starPos[i * 3] = (Math.random() - 0.5) * 32;
      starPos[i * 3 + 1] = Math.random() * 5.6 - 1.0;
      starPos[i * 3 + 2] = (Math.random() - 0.5) * 7;
    }
    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute('position', new THREE.BufferAttribute(starPos, 3));
    const starMat = new THREE.PointsMaterial({
      color: 0x94a3b8,
      size: 0.075,
      transparent: true,
      opacity: 0.5,
    });
    const stars = new THREE.Points(starGeo, starMat);
    scene.add(stars);
    disposables.geometries.push(starGeo);
    disposables.materials.push(starMat);

    // Raycaster & Pointer Interaction
    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2(-99, -99);
    const mouseParallax = { x: 0, y: 0 };
    let activeHoverKey = null;

    function updatePointer(e) {
      const rect = renderer.domElement.getBoundingClientRect();
      const nx = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      const ny = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      pointer.set(nx, ny);
      mouseParallax.x = nx * 0.75;
      mouseParallax.y = ny * 0.35;
    }

    function handlePointerLeave() {
      pointer.set(-99, -99);
      mouseParallax.x = 0;
      mouseParallax.y = 0;
      if (activeHoverKey !== null) {
        activeHoverKey = null;
        setHoveredKey(null);
      }
      renderer.domElement.style.cursor = 'default';
    }

    function handleClick() {
      if (activeHoverKey && onNavigateRef.current) {
        onNavigateRef.current(activeHoverKey);
      }
    }

    renderer.domElement.addEventListener('pointermove', updatePointer);
    renderer.domElement.addEventListener('pointerleave', handlePointerLeave);
    renderer.domElement.addEventListener('click', handleClick);

    const resizeObserver = new ResizeObserver(() => {
      if (!container) return;
      const w = container.clientWidth || 720;
      const h = container.clientHeight || 325;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    });
    resizeObserver.observe(container);

    const clock = new THREE.Clock();
    const tempVec = new THREE.Vector3();
    let rafId = 0;

    function animate() {
      rafId = window.requestAnimationFrame(animate);
      const t = clock.getElapsedTime();
      const currentFocus = focusedStageRef.current;

      // Raycast hover check
      raycaster.setFromCamera(pointer, camera);
      const hits = raycaster.intersectObjects(hitTargets, false);
      const hitKey = hits.length > 0 ? hits[0].object.userData.nodeKey : null;
      if (hitKey !== activeHoverKey) {
        activeHoverKey = hitKey;
        setHoveredKey(hitKey);
        renderer.domElement.style.cursor = hitKey ? 'pointer' : 'default';
      }

      const effectiveHoverKey = hitKey || hoveredKeyRef.current;
      const hoveredEntry = effectiveHoverKey
        ? nodeEntries.find((entry) => entry.node.key === effectiveHoverKey)
        : null;

      // Smooth camera transition + responsive full-width framing + hover zoom
      const targetStage = ERP_STAGE_DIVISIONS.find((s) => s.id === currentFocus);
      const fitAllZ = 13.7 / (tanHalfFov * Math.max(camera.aspect || 3.2, 1.35));
      const responsiveAllZ = Math.max(10.6, Math.min(22.0, fitAllZ));
      const baseX = targetStage ? targetStage.camX : 0;
      const baseY = targetStage ? 2.45 : 2.75;
      const baseZ = targetStage ? targetStage.camZ : responsiveAllZ;

      const desiredX = baseX + mouseParallax.x + (hoveredEntry ? hoveredEntry.node.x * 0.14 : 0);
      const desiredY = baseY + mouseParallax.y - (hoveredEntry ? 0.14 : 0);
      const desiredZ = baseZ - (hoveredEntry ? 0.95 : 0);

      camera.position.x += (desiredX - camera.position.x) * 0.065;
      camera.position.y += (desiredY - camera.position.y) * 0.065;
      camera.position.z += (desiredZ - camera.position.z) * 0.065;
      camera.lookAt(
        (targetStage ? targetStage.camX * 0.65 : 0) + (hoveredEntry ? hoveredEntry.node.x * 0.12 : 0),
        0.25,
        0
      );

      // Dim unselected stage platforms when focusing a stage
      stageObjects.forEach(({ stageId, padMat, borderMat }) => {
        const dimmed = currentFocus !== 'all' && stageId !== currentFocus;
        padMat.opacity += ((dimmed ? 0.05 : 0.16) - padMat.opacity) * 0.1;
        borderMat.opacity += ((dimmed ? 0.18 : 0.55) - borderMat.opacity) * 0.1;
      });

      const canvasWidth = container.clientWidth || 720;
      const canvasHeight = container.clientHeight || 325;

      // Animate floating 3D stage nodes + project floating HTML labels
      nodeEntries.forEach((entry) => {
        const { node, group, mesh, ring, mat, ringMat, isMine, baseY: nodeBaseY, phase } = entry;
        const isHovered = effectiveHoverKey === node.key;
        const isFocusStage = currentFocus === 'all' || node.stageId === currentFocus;

        group.position.y = nodeBaseY + Math.sin(t * 1.45 + phase) * 0.14 + (isHovered ? 0.14 : 0);
        mesh.rotation.y = t * 0.55 + phase;
        mesh.rotation.x = Math.sin(t * 0.7 + phase) * 0.18;
        ring.rotation.z = t * (isMine ? 0.8 : 0.35);

        const targetScale = isHovered ? 1.24 : isFocusStage ? 1.0 : 0.8;
        group.scale.x += (targetScale - group.scale.x) * 0.12;
        group.scale.y += (targetScale - group.scale.y) * 0.12;
        group.scale.z += (targetScale - group.scale.z) * 0.12;

        const targetEmissive = isHovered ? 0.72 : isMine ? 0.4 : isFocusStage ? 0.16 : 0.06;
        mat.emissiveIntensity += (targetEmissive - mat.emissiveIntensity) * 0.1;
        ringMat.opacity += ((isHovered ? 1 : isMine ? 0.88 : isFocusStage ? 0.32 : 0.12) - ringMat.opacity) * 0.1;

        const labelEl = labelRefs.current[node.key];
        if (labelEl) {
          tempVec.set(group.position.x, group.position.y + 0.76, group.position.z);
          tempVec.project(camera);
          const screenX = (tempVec.x * 0.5 + 0.5) * canvasWidth;
          const screenY = (-tempVec.y * 0.5 + 0.5) * canvasHeight;
          const pinScale = isHovered ? 1.08 : 1;
          labelEl.style.transform = `translate3d(${screenX.toFixed(1)}px, ${screenY.toFixed(1)}px, 0) translate(-50%, -100%) scale(${pinScale})`;
          labelEl.style.opacity = tempVec.z < 1 ? (isFocusStage ? '1' : '0.38') : '0';
        }
      });

      // Flowing stream particles across the 4 stages
      pulses.forEach((p) => {
        const u = (t * 0.11 + p.offset) % 1;
        flowCurve.getPointAt(u, p.mesh.position);
      });

      stars.rotation.y = Math.sin(t * 0.12) * 0.06;
      renderer.render(scene, camera);
    }

    animate();

    return () => {
      window.cancelAnimationFrame(rafId);
      resizeObserver.disconnect();
      renderer.domElement.removeEventListener('pointermove', updatePointer);
      renderer.domElement.removeEventListener('pointerleave', handlePointerLeave);
      renderer.domElement.removeEventListener('click', handleClick);

      disposables.geometries.forEach((g) => g.dispose());
      disposables.materials.forEach((m) => m.dispose());
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
  }, [flatNodes, role]);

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

      {!webglUnsupported && (
        <div className="stages-3d-viewport" ref={mountRef}>
          <div className="stages-3d-overlay" aria-hidden="true">
            {flatNodes.map((node) => {
              const isMine = node.roles.includes(role);
              const isHovered = hoveredKey === node.key;
              return (
                <button
                  key={node.key}
                  ref={(el) => {
                    labelRefs.current[node.key] = el;
                  }}
                  type="button"
                  className={`stage-3d-pin ${isMine ? 'stage-3d-pin-mine' : ''} ${
                    isHovered ? 'stage-3d-pin-hovered' : ''
                  }`}
                  style={{ '--stage-accent': node.accent }}
                  onMouseEnter={() => setHoveredKey(node.key)}
                  onMouseLeave={() => setHoveredKey(null)}
                  onClick={() => onNavigate(node.key)}
                >
                  <strong>{node.label}</strong>
                  <span>{node.note}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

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
                  const mine = node.roles.includes(role);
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
