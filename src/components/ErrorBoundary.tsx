import React from 'react';
import { AlertTriangle, RefreshCw, X } from 'lucide-react';

interface ErrorBoundaryProps {
  children: React.ReactNode;
  title?: string;
  description?: string;
  /** Changing this key automatically clears the error state */
  resetKey?: string | number | boolean | null;
  onClose?: () => void;
  compact?: boolean;
  showResetCache?: boolean;
}

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, errorMessage: '' };
  }

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    const message =
      error instanceof Error
        ? error.message
        : typeof error === 'string'
        ? error
        : 'Error inesperado al renderizar este componente.';
    return {
      hasError: true,
      errorMessage: message,
    };
  }

  componentDidCatch(error: unknown, info: React.ErrorInfo): void {
    console.error('[SelfSME ErrorBoundary]', error, info.componentStack);
  }

  componentDidUpdate(prevProps: ErrorBoundaryProps): void {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false, errorMessage: '' });
    }
  }

  handleRetry = () => {
    this.setState({ hasError: false, errorMessage: '' });
  };

  handleClose = () => {
    this.setState({ hasError: false, errorMessage: '' });
    if (this.props.onClose) {
      this.props.onClose();
    }
  };

  handleResetCacheAndReload = () => {
    try {
      window.localStorage.removeItem('selfsme_language');
      window.sessionStorage.removeItem('selfsme_navigation_state_v1');
      if (window.location.hash) {
        window.location.hash = '#/inicio';
      }
    } catch {
      // Ignore storage access errors in restricted contexts
    }
    this.setState({ hasError: false, errorMessage: '' });
    if (typeof window !== 'undefined' && typeof window.location?.reload === 'function') {
      window.location.reload();
    }
  };

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const {
      title = 'No se pudo cargar esta vista',
      description = 'Ha ocurrido un error inesperado al mostrar estos datos. Puedes reintentar o cerrar sin perder tu trabajo.',
      onClose,
      compact = false,
      showResetCache = false,
    } = this.props;

    if (compact) {
      return (
        <div
          role="alert"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 backdrop-blur-[2px] p-4"
        >
          <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-[0_24px_60px_rgba(0,0,0,0.18)] border border-black/[0.06] space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-3">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#FFF0F0] text-[#D32F2F]">
                  <AlertTriangle className="h-5 w-5" aria-hidden="true" />
                </span>
                <div>
                  <h2 className="text-[16px] font-semibold text-[#1D1D1F]">{title}</h2>
                  <p className="mt-1 text-[13px] text-[#6E6E73] leading-relaxed">{description}</p>
                </div>
              </div>
              {onClose && (
                <button
                  type="button"
                  onClick={this.handleClose}
                  aria-label="Cerrar"
                  className="flex h-8 w-8 items-center justify-center rounded-lg text-[#6E6E73] hover:bg-black/[0.05]"
                >
                  <X className="h-4 w-4" />
                </button>
              )}
            </div>

            {this.state.errorMessage && (
              <div className="rounded-xl bg-[#F5F5F7] px-3.5 py-2.5 font-mono text-[11px] text-[#6E6E73] break-words">
                {this.state.errorMessage}
              </div>
            )}

            <div className="flex items-center justify-end gap-2.5 pt-1">
              {onClose && (
                <button
                  type="button"
                  onClick={this.handleClose}
                  className="rounded-xl px-4 py-2 text-[13px] font-medium text-[#6E6E73] hover:bg-black/[0.05]"
                >
                  Cerrar
                </button>
              )}
              <button
                type="button"
                onClick={this.handleRetry}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[#0071E3] px-4 py-2 text-[13px] font-medium text-white shadow-sm hover:bg-[#0077ED]"
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Reintentar</span>
              </button>
            </div>
          </div>
        </div>
      );
    }

    return (
      <div
        role="alert"
        className="rounded-2xl bg-white p-8 shadow-[0_1px_3px_rgba(0,0,0,0.04)] border border-black/[0.05] text-center max-w-lg mx-auto my-8 space-y-4"
      >
        <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-[#FFF0F0] text-[#D32F2F]">
          <AlertTriangle className="h-6 w-6" aria-hidden="true" />
        </span>
        <div>
          <h2 className="text-[18px] font-semibold text-[#1D1D1F]">{title}</h2>
          <p className="mt-1.5 text-[13px] text-[#6E6E73] leading-relaxed">{description}</p>
        </div>
        {this.state.errorMessage && (
          <p className="rounded-xl bg-[#F5F5F7] px-3.5 py-2 font-mono text-[11px] text-[#6E6E73] break-words">
            {this.state.errorMessage}
          </p>
        )}
        <div className="flex flex-wrap items-center justify-center gap-2.5 pt-2">
          <button
            type="button"
            onClick={this.handleRetry}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#0071E3] px-4 py-2.5 text-[13px] font-medium text-white shadow-sm hover:bg-[#0077ED]"
          >
            <RefreshCw className="h-4 w-4" aria-hidden="true" />
            <span>Reintentar</span>
          </button>
          {showResetCache && (
            <button
              type="button"
              onClick={this.handleResetCacheAndReload}
              className="rounded-xl bg-[#F5F5F7] px-4 py-2.5 text-[13px] font-medium text-[#1D1D1F] hover:bg-black/[0.08]"
            >
              Limpiar caché y recargar
            </button>
          )}
          {onClose && (
            <button
              type="button"
              onClick={this.handleClose}
              className="rounded-xl bg-[#F5F5F7] px-4 py-2.5 text-[13px] font-medium text-[#1D1D1F] hover:bg-black/[0.08]"
            >
              Cerrar
            </button>
          )}
        </div>
      </div>
    );
  }
}
