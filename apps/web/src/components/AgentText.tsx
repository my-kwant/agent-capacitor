import type { ReactNode } from 'react';
import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';

// An agent's reply as markdown, GitHub-flavoured for its tables. Raw HTML
// shows as text, never as elements, and a link shows as its text and address:
// a click would send whatever the agent put in the address to another site.

const components: Components = {
  a: ({ href, children }) => <span>{withAddress(children, href)}</span>,
  img: ({ alt }) => <span>{alt}</span>,
};

export function AgentText({ text }: { text: string }) {
  return (
    <div className="text md">
      <Markdown remarkPlugins={[remarkGfm]} components={components}>
        {text}
      </Markdown>
    </div>
  );
}

/** "Reuters (https://…)", or the address alone when it is its own text, as a bare URL is. */
function withAddress(children: ReactNode, href: string | undefined): ReactNode {
  if (!href) {
    return children;
  }
  const text = typeof children === 'string' ? children : undefined;
  const isOwnText = text !== undefined && [text, `http://${text}`, `https://${text}`, `mailto:${text}`].includes(href);
  if (isOwnText) {
    return children;
  }
  return (
    <>
      {children} ({href})
    </>
  );
}
