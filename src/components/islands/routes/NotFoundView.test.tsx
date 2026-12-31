// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import NotFoundView from './NotFoundView';

/**
 * Plan A7: `NotFoundView` is rendered two ways. Inside a route view (the
 * router already wrapped that in `<main>`) it must not add a second main
 * landmark; as the shell's own top-level content for an unmatched URL
 * (`standalone`) it IS the page's main landmark.
 */
describe('NotFoundView', () => {
  it('nested in a route view: no landmark of its own and no second h1 (the view owns the page heading)', () => {
    render(
      <main>
        <h1 className="sr-only">Expense</h1>
        <NotFoundView />
      </main>,
    );
    expect(screen.getAllByRole('main')).toHaveLength(1);
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(screen.getByRole('heading', { level: 2, name: 'Page not found' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back home' })).toBeInTheDocument();
  });

  it('standalone: it is the main landmark', () => {
    render(<NotFoundView standalone />);
    expect(screen.getByRole('main')).toHaveAttribute('id', 'main-content');
    expect(screen.getByRole('heading', { level: 1, name: 'Page not found' })).toBeInTheDocument();
  });
});

describe('NotFoundView for a missing resource (plan B21g)', () => {
  it('says the expense was deleted or is not visible, and links back to the expense list', () => {
    render(<NotFoundView resource="expense" />);
    expect(screen.getByText(/deleted or you don.t have access/i)).toBeInTheDocument();
    expect(screen.queryByText(/bug worth filing/i)).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to expenses' })).toHaveAttribute(
      'href',
      '/expenses/list',
    );
  });

  it('keeps the bug-report copy for an unknown route', () => {
    render(<NotFoundView standalone />);
    expect(screen.getByText(/bug worth filing/i)).toBeInTheDocument();
  });
});
