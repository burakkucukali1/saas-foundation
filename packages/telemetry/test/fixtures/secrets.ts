// Fictional values the fixture app sends and logs; the test asserts none of them is exported.
export const FIXTURE_SECRETS = {
  password: 'fictional-password-7f3a',
  email: 'alice@example.test',
  token: 'fictionalToken9c41e2',
} as const;

export const INCOMING_TRACE_ID = '0af7651916cd43dd8448eb211c80319c';
export const INCOMING_TRACEPARENT = `00-${INCOMING_TRACE_ID}-b7ad6b7169203331-01`;
