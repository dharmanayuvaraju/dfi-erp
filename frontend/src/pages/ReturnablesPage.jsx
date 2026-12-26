import { useCallback, useEffect, useState } from 'react';
import {
  issueReturnableLoan,
  listReturnableLoans,
  receiveReturnableLoan,
} from '../../../backend/services/returnsService';
import { listRawStock } from '../../../backend/services/inventoryService';
import { listFgStock } from '../../../backend/services/fgService';
import { formatFirebaseError } from '../../../backend/services/authService';
import { useAuth } from '../context/useAuth';
import { useToast } from '../context/useToast';
import { formatShortTime } from '../utils/formatters';
import Icon from '../components/Icon';

export default function ReturnablesPage() {
  const { profile } = useAuth();
  const { showToast } = useToast();

  const [scope, setScope] = useState('raw');
  const [lotId, setLotId] = useState('');
  const [qty, setQty] = useState('1');
  const [borrower, setBorrower] = useState('');
  const [expectedReturnDate, setExpectedReturnDate] = useState('');
  const [notes, setNotes] = useState('');
  const [selectedSerials, setSelectedSerials] = useState([]);

  const [loans, setLoans] = useState([]);
  const [rawLots, setRawLots] = useState([]);
  const [fgLots, setFgLots] = useState([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [ln, rs, fs] = await Promise.all([
        listReturnableLoans(),
        listRawStock(),
        listFgStock(),
      ]);
      setLoans(ln);
      setRawLots(rs.filter((l) => Number(l.qty || 0) > 0));
      setFgLots(fs.filter((l) => Number(l.qty || 0) > 0));
    } catch (err) {
      setError(formatFirebaseError(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    Promise.all([listReturnableLoans(), listRawStock(), listFgStock()])
      .then(([ln, rs, fs]) => {
        if (!active) return;
        setLoans(ln);
        setRawLots(rs.filter((l) => Number(l.qty || 0) > 0));
        setFgLots(fs.filter((l) => Number(l.qty || 0) > 0));
      })
      .catch((err) => {
        if (active) setError(formatFirebaseError(err));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const availableLots = scope === 'fg' ? fgLots : rawLots;
  const activeLot = availableLots.find((l) => l.id === lotId) || null;

  async function handleIssue(e) {
    e.preventDefault();
    setSaving(true);
    try {
      const created = await issueReturnableLoan(
        {
          scope,
          lotId,
          qty: Number(qty),
          borrower,
          expectedReturnDate,
          notes,
          serialNumbers: scope === 'fg' ? selectedSerials : [],
        },
        profile
      );
      showToast(`Issued Returnable ${created.loanNumber} to ${borrower}.`, 'success');
      setQty('1');
      setBorrower('');
      setNotes('');
      setSelectedSerials([]);
      await loadAll();
    } catch (err) {
      showToast(formatFirebaseError(err), 'error');
    } finally {
      setSaving(false);
    }
  }

  async function handleReceive(loan, markLost = false) {
    const outstanding =
      Number(loan.issuedQty || 0) - Number(loan.returnedQty || 0) - Number(loan.lostQty || 0);
    if (outstanding <= 0) return;

    const inputQty = window.prompt(
      `${markLost ? 'Mark Lost/Damaged' : 'Receive back'} quantity (outstanding ${outstanding}):`,
      String(outstanding)
    );
    if (inputQty === null) return;

    const reason = markLost
      ? window.prompt('Mandatory reason for Lost / Damaged write-off:', 'Damaged on vendor test bench')
      : '';
    if (markLost && !reason) return;

    setSaving(true);
    try {
      const res = await receiveReturnableLoan(
        { loanId: loan.id, returnQty: Number(inputQty), markLost, reason },
        profile
      );
      showToast(
        markLost
          ? `Recorded Lost/Damaged on ${loan.id} (created ${res.rejectionNumber}).`
          : `Received ${inputQty} back on ${loan.id} (${res.status}).`,
        'success'
      );
      await loadAll();
    } catch (err) {
      showToast(formatFirebaseError(err), 'error');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="page-stack">
      <div className="page-header">
        <div>
          <h2>Returnables &amp; Loanable Stock (`returnableLoans`)</h2>
          <p className="muted">
            Issue and receive temporary vendor/testing stock. Marking Lost or Damaged automatically creates a Rejected row.
          </p>
        </div>
      </div>

      <div className="info-callout">
        <Icon name="info" size={16} />
        <span>
          <strong>Policy Note:</strong> FG issued through an MR or as a Returnable is deliberately NOT retest-gated (only GDN / external sales outward warns on overdue retesting).
        </span>
      </div>

      {error && <div className="alert alert-danger">{error}</div>}

      <section className="panel">
        <form onSubmit={handleIssue}>
          <div className="form-grid-3">
            <div className="form-group">
              <label>Stock Type</label>
              <select
                value={scope}
                onChange={(e) => {
                  setScope(e.target.value);
                  setLotId('');
                  setSelectedSerials([]);
                }}
              >
                <option value="raw">Raw Material (`rawStock`)</option>
                <option value="fg">Finished Goods (`fgStock`)</option>
              </select>
            </div>
            <div className="form-group">
              <label>Lot / Bin</label>
              <select value={lotId} onChange={(e) => setLotId(e.target.value)} required>
                <option value="">-- Select Lot --</option>
                {availableLots.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.id} ({l.qty} available)
                  </option>
                ))}
              </select>
            </div>
            <div className="form-group">
              <label>Quantity</label>
              <input
                type="number"
                step="1"
                min="1"
                max={activeLot?.qty || 9999}
                value={qty}
                onChange={(e) => setQty(e.target.value)}
                required
              />
            </div>
            <div className="form-group">
              <label>Borrower / Vendor / Engineer</label>
              <input
                type="text"
                value={borrower}
                onChange={(e) => setBorrower(e.target.value)}
                placeholder="R&D Lab / Test Bench..."
                required
              />
            </div>
            <div className="form-group">
              <label>Expected Return Date</label>
              <input
                type="date"
                value={expectedReturnDate}
                onChange={(e) => setExpectedReturnDate(e.target.value)}
              />
            </div>
            <div className="form-group">
              <label>Notes</label>
              <input
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Purpose of loan..."
              />
            </div>
          </div>

          {scope === 'fg' && activeLot?.serialNumbers?.length > 0 && (
            <div className="form-group" style={{ marginTop: 10 }}>
              <label>Select FG Serials ({selectedSerials.length} of {qty})</label>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {activeLot.serialNumbers.map((sn) => (
                  <label key={sn} className="checkbox-pill">
                    <input
                      type="checkbox"
                      checked={selectedSerials.includes(sn)}
                      onChange={() =>
                        setSelectedSerials((prev) =>
                          prev.includes(sn) ? prev.filter((x) => x !== sn) : [...prev, sn]
                        )
                      }
                    />
                    <code>{sn}</code>
                  </label>
                ))}
              </div>
            </div>
          )}

          <div className="form-actions" style={{ marginTop: 12 }}>
            <button type="submit" className="btn btn-primary" disabled={saving || !lotId}>
              Issue Returnable Loan
            </button>
          </div>
        </form>
      </section>

      <section className="panel">
        <h3>Returnable Loans Register ({loans.length})</h3>
        {loading ? (
          <p className="muted">Loading loans...</p>
        ) : (
          <div className="table-scroll">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Loan No</th>
                  <th>Borrower</th>
                  <th>Item / Lot</th>
                  <th>Issued</th>
                  <th>Returned</th>
                  <th>Lost</th>
                  <th>Status</th>
                  <th>Created</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {loans.map((ln) => {
                  const openBal =
                    Number(ln.issuedQty || 0) - Number(ln.returnedQty || 0) - Number(ln.lostQty || 0);
                  return (
                    <tr key={ln.id}>
                      <td><code>{ln.loanNumber || ln.id}</code></td>
                      <td>{ln.borrower}</td>
                      <td><strong>{ln.itemCode}</strong> · <code>{ln.lotId}</code></td>
                      <td>{ln.issuedQty}</td>
                      <td>{ln.returnedQty || 0}</td>
                      <td>{ln.lostQty || 0}</td>
                      <td>
                        <span className={`badge ${ln.status === 'Returned' ? 'badge-emerald' : ln.status === 'Lost or Damaged' ? 'badge-rose' : 'badge-amber'}`}>
                          {ln.status}
                        </span>
                      </td>
                      <td>{formatShortTime(ln.createdAt)}</td>
                      <td style={{ display: 'flex', gap: 6 }}>
                        {openBal > 0 && (
                          <>
                            <button
                              type="button"
                              className="btn btn-primary btn-sm"
                              disabled={saving}
                              onClick={() => handleReceive(ln, false)}
                            >
                              Receive
                            </button>
                            <button
                              type="button"
                              className="btn btn-outline btn-sm"
                              disabled={saving}
                              onClick={() => handleReceive(ln, true)}
                            >
                              Lost/Damaged
                            </button>
                          </>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
