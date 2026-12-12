import React from 'react';
import { RotateCcw, ShieldAlert } from 'lucide-react';

/**
 * Top-level safety boundary preventing unhandled UI render errors from crashing
 * the FundTrace application without erasing persisted store data.
 */
export default class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, errorMessage: '' };
  }

  static getDerivedStateFromError(error) {
    return {
      hasError: true,
      errorMessage: error?.message ? String(error.message) : 'Unexpected rendering error.'
    };
  }

  componentDidCatch(error) {
    if (typeof this.props.onError === 'function') {
      this.props.onError(error);
    }
  }

  handleRecover = () => {
    this.setState({ hasError: false, errorMessage: '' });
    if (typeof this.props.onReset === 'function') {
      this.props.onReset();
    }
  };

  render() {
    if (this.state.hasError) {
      return (
        <div
          data-testid="app-error-boundary"
          role="alert"
          className="min-h-screen bg-slate-950 text-slate-100 flex items-center justify-center p-6"
        >
          <div className="max-w-lg w-full rounded-2xl border border-rose-500/40 bg-slate-900 p-6 space-y-4 shadow-2xl">
            <div className="flex items-center gap-2.5 text-rose-300">
              <ShieldAlert className="h-6 w-6 shrink-0" />
              <h1 className="text-base font-bold text-white">FundTrace Workspace Recovery</h1>
            </div>
            <p className="text-xs text-slate-300 leading-relaxed">
              A recoverable view error interrupted rendering. Your persisted transactions, advisory
              decisions, and audit records remain intact.
            </p>
            {this.state.errorMessage && (
              <div className="rounded-xl border border-slate-800 bg-slate-950 p-3 font-mono text-[11px] text-rose-200 break-words">
                {this.state.errorMessage}
              </div>
            )}
            <button
              type="button"
              data-testid="error-boundary-recover-btn"
              onClick={this.handleRecover}
              className="inline-flex items-center gap-2 rounded-xl border border-cyan-500/40 bg-cyan-500/20 px-4 py-2 text-xs font-semibold text-cyan-100 hover:bg-cyan-500/30"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Return to Portal Selection
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
