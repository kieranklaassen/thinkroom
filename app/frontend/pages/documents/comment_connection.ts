// Inertia also calls onNetworkError when showing an answer failed. Returning
// false swallows the error, which only a lost connection deserves.
export const isLostConnection = (error: Error) => 'code' in error && error.code === 'ERR_NETWORK'
