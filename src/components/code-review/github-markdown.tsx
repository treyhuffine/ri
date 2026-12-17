import { Streamdown } from 'streamdown';
import { InlineAction } from '@/components/system/inline-action';

/** GitHub text never resolves Ri references or loads external tracking images. */
export function GitHubMarkdown({ body, url }: { body: string; url: string }) {
  return <Streamdown mode="static" className="chat-markdown markdown-doc" components={{
    img: ({ alt }) => <span>{alt || 'Image on GitHub'}</span>,
    a: ({ href, children }) => {
      if (!href) return <>{children}</>;
      let target: URL;
      try { target = new URL(href, url); } catch { return <>{children}</>; }
      return /^https?:$/.test(target.protocol) ?
        <InlineAction appearance="link" asChild><a href={target.href} target="_blank" rel="noopener noreferrer">{children}</a></InlineAction> :
        <>{children}</>;
    },
  }}>{body}</Streamdown>;
}
