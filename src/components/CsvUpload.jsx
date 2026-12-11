import React, { useState } from 'react';
import { AlertCircle, CheckCircle2, FileUp, Upload } from 'lucide-react';
import { parseAndValidateTransactionCsv } from '../upload.js';
import { formatCurrency } from '../utils/typology.js';

const SAMPLE_CSV = `txId,from,to,amount,channel,timestamp,note
TX-0901,ACC-1005,ACC-1003,64000,NEFT,2026-12-10T10:12:00Z,Valid dormant spike
TX-0902,ACC-1001,ACC-1002,47500,IMPS,2026-12-10T10:15:00Z,Valid structuring
TX-0903,ACC-9999,ACC-1002,12000,UPI,2026-12-10T10:16:00Z,Unknown sender
TX-0904,ACC-1001,ACC-1001,-500,CASH,2026-12-10T10:17:00Z,Invalid row`;

export default function CsvUpload({ accounts, transactions, onImportValidRows }) {
  const [csvText, setCsvText] = useState('');
  const [preview, setPreview] = useState(null);
  const [importFeedback, setImportFeedback] = useState(null);

  function runParse(text) {
    setPreview(parseAndValidateTransactionCsv(text, { accounts, existingTransactions: transactions }));
    setImportFeedback(null);
  }

  function handleFileChange(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const content = String(reader.result || '');
      setCsvText(content);
      runParse(content);
    };
    reader.readAsText(file);
  }

  function handleImport() {
    if (!preview || preview.validRows.length === 0) return;
    const count = onImportValidRows(preview.validRows);
    setImportFeedback(`Imported ${count} row(s).`);
    setPreview(null);
  }

  return (
    <div className="rounded-2xl border border-slate-800/90 bg-slate-900/60 p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs">
          <span className="font-semibold text-white">CSV Upload</span>
          <span className="font-mono text-[11px] text-slate-400">txId,from,to,amount,channel,timestamp</span>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setCsvText(SAMPLE_CSV);
              runParse(SAMPLE_CSV);
            }}
            className="rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 text-xs font-medium text-slate-200 hover:bg-slate-700"
          >
            Sample CSV
          </button>
          <label className="cursor-pointer inline-flex items-center gap-1 rounded-lg border border-cyan-500/40 bg-cyan-500/15 px-2.5 py-1 text-xs font-semibold text-cyan-200 hover:bg-cyan-500/25">
            <FileUp className="h-3.5 w-3.5" />
            Upload
            <input type="file" accept=".csv,text/csv" onChange={handleFileChange} className="hidden" />
          </label>
        </div>
      </div>

      <textarea
        rows={4}
        value={csvText}
        onChange={(e) => setCsvText(e.target.value)}
        placeholder="Paste CSV..."
        className="w-full rounded-xl border border-slate-800 bg-slate-950 p-2.5 font-mono text-xs text-slate-200 placeholder:text-slate-600 focus:border-cyan-500 focus:outline-none"
      />

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => runParse(csvText)}
          className="rounded-lg bg-slate-800 border border-slate-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-700"
        >
          Validate CSV
        </button>
        {preview && preview.validRows.length > 0 && (
          <button
            type="button"
            onClick={handleImport}
            className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500"
          >
            <Upload className="h-3.5 w-3.5" />
            Import {preview.validRows.length} Valid
          </button>
        )}
      </div>

      {importFeedback && (
        <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-1.5 text-xs text-emerald-200">
          {importFeedback}
        </div>
      )}

      {preview && (
        <div className="space-y-3 text-xs">
          {preview.headerErrors.length > 0 && (
            <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 p-2.5 text-rose-200">
              {preview.headerErrors.join('; ')}
            </div>
          )}

          {preview.validRows.length > 0 && (
            <div className="overflow-x-auto rounded-xl border border-slate-800">
              <div className="flex items-center gap-1.5 bg-slate-950 px-3 py-1.5 font-semibold text-emerald-300">
                <CheckCircle2 className="h-3.5 w-3.5" /> Valid ({preview.validRows.length})
              </div>
              <table className="w-full text-left">
                <tbody className="divide-y divide-slate-800/60">
                  {preview.validRows.map((row) => (
                    <tr key={row.txId}>
                      <td className="px-3 py-1.5 font-mono text-emerald-300">{row.txId}</td>
                      <td className="px-3 py-1.5 font-mono">{row.from} → {row.to}</td>
                      <td className="px-3 py-1.5 font-mono">{formatCurrency(row.amount)}</td>
                      <td className="px-3 py-1.5">{row.channel}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {preview.rejectedRows.length > 0 && (
            <div className="overflow-x-auto rounded-xl border border-rose-500/30">
              <div className="flex items-center gap-1.5 bg-slate-950 px-3 py-1.5 font-semibold text-rose-300">
                <AlertCircle className="h-3.5 w-3.5" /> Rejected ({preview.rejectedRows.length})
              </div>
              <table className="w-full text-left">
                <tbody className="divide-y divide-slate-800/60">
                  {preview.rejectedRows.map((rej) => (
                    <tr key={rej.rowNumber} className="bg-rose-500/5">
                      <td className="px-3 py-1.5 font-mono text-rose-300">#{rej.rowNumber}</td>
                      <td className="px-3 py-1.5 text-rose-200">{rej.reasons.join('; ')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
