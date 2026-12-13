import React from 'react';

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { hasError: true, message: error.message || 'অপ্রত্যাশিত ত্রুটি ঘটেছে।' };
  }

  componentDidCatch(error: Error) {
    console.error('Application ErrorBoundary caught:', error);
  }

  render() {
    if (this.state.hasError) {
      const isEn =
        typeof document !== 'undefined' &&
        document.documentElement.getAttribute('lang') === 'en';
      return (
        <div className="min-h-screen bg-[#FAF6F0] flex items-center justify-center p-4">
          <div className="card-surface max-w-md w-full p-6 text-center space-y-4 border border-[#ECE5DA]">
            <h1 className="text-xl font-bold text-[#1A2421]">
              {isEn ? 'Something went wrong' : 'একটি সমস্যা হয়েছে'}
            </h1>
            <p className="text-sm text-[#4E5E59] break-words">
              {isEn
                ? 'A connection or permission error occurred. Please reload the page and try again.'
                : 'সার্ভারে সংযোগ বা অনুমতিজনিত ত্রুটি ঘটেছে। পেজ রিলোড করে আবার চেষ্টা করুন।'}
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="w-full min-h-[44px] px-5 py-2.5 rounded-xl bg-[#0E6B5C] text-white font-semibold hover:bg-[#0B564A] transition-colors cursor-pointer"
            >
              {isEn ? 'Reload Page' : 'পেজ রিলোড করুন'}
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
