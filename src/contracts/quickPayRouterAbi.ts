/** Minimal ABI for contracts/QuickPayRouter.sol (payments and the reads the app needs). */
export const quickPayRouterAbi = [
  {
    type: 'function',
    name: 'payTo',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'recipient', type: 'address' },
      { name: 'amount', type: 'uint256' },
      { name: 'reference_', type: 'bytes32' },
    ],
    outputs: [],
  },
  { type: 'function', name: 'usdc', stateMutability: 'view', inputs: [], outputs: [{ name: '', type: 'address' }] },
  { type: 'function', name: 'owner', stateMutability: 'view', inputs: [], outputs: [{ name: '', type: 'address' }] },
  { type: 'function', name: 'paused', stateMutability: 'view', inputs: [], outputs: [{ name: '', type: 'bool' }] },
  {
    type: 'event',
    name: 'PaymentSent',
    inputs: [
      { name: 'payer', type: 'address', indexed: true },
      { name: 'recipient', type: 'address', indexed: true },
      { name: 'amount', type: 'uint256', indexed: false },
      { name: 'reference_', type: 'bytes32', indexed: true },
    ],
  },
  // The router's custom errors, so a failed simulation names the rule that was broken instead of showing a raw selector.
  { type: 'error', name: 'ZeroAddress', inputs: [] },
  { type: 'error', name: 'TokenHasNoCode', inputs: [{ name: 'token', type: 'address' }] },
  { type: 'error', name: 'ZeroAmount', inputs: [] },
  { type: 'error', name: 'SelfPayment', inputs: [] },
  { type: 'error', name: 'InvalidRecipient', inputs: [{ name: 'recipient', type: 'address' }] },
  { type: 'error', name: 'OwnershipRenunciationDisabled', inputs: [] },
  { type: 'error', name: 'EnforcedPause', inputs: [] },
  { type: 'error', name: 'ExpectedPause', inputs: [] },
  { type: 'error', name: 'ReentrancyGuardReentrantCall', inputs: [] },
  { type: 'error', name: 'OwnableUnauthorizedAccount', inputs: [{ name: 'account', type: 'address' }] },
  { type: 'error', name: 'SafeERC20FailedOperation', inputs: [{ name: 'token', type: 'address' }] },
] as const
