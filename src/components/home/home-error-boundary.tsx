'use client';

import { Button } from '@/components/system/button';
import { chosenInterface } from '@/lib/client/interface-choice';
import { Component, type ReactNode } from 'react';

/** A render failure stays inside its Home document. Saved drafts remain scoped. */
export class HomeErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    if (this.state.failed) return <div role="alert" className="p-6 text-sm">This view could not load. Your saved drafts are kept. <Button
      onClick={() => this.setState({ failed: false })}
      variant="link"
      size="sm"
    >Try again</Button>{chosenInterface() !== 'standard' && <> or <Button asChild variant="link" size="sm"><a href="/interface">choose another interface</a></Button></>}</div>;
    return this.props.children;
  }
}
