import { Message, Shell } from '@sparcd/auth-ui';

export function App() {
  return <Shell toolName="Admin">{() => <Message>Loading…</Message>}</Shell>;
}
