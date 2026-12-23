/** Sample content for the preview and local development. Every name is made up. */
export const SAMPLE: {
  suite: string;
  results: string;
  cases: (string | [title: string, action: string, expected: string])[];
}[] = [
  {
    suite: 'Checkout',
    results: 'pppfppbpfppfpu',
    cases: [
      ['Pay with a saved card', 'Choose the saved card and pay', 'The order is confirmed once'],
      ['Pay with a new card', 'Enter a new card and pay', 'The order is confirmed and the card can be saved'],
      ['Pay with a digital wallet', 'Choose the wallet and approve', 'The order is confirmed without card entry'],
      ['Card declined shows a reason', 'Pay with a card set to decline', 'The page says why and keeps the cart'],
      ['Retry payment after a decline', 'Change the card and pay again', 'One order is created'],
      ['3-D Secure challenge completes', 'Pass the bank challenge', 'Checkout returns to the confirmation page'],
      [
        'Payment times out safely',
        'Hold the payment response for 60 seconds',
        'No order is created and the cart is kept',
      ],
      ['Apply a percentage discount', 'Enter SAVE10', 'The total drops by 10 percent'],
      ['Expired code is rejected', 'Enter a code that ended yesterday', 'The code is refused with its end date'],
      ['Two codes cannot be combined', 'Enter a second code', 'The second code is refused'],
      ['Free delivery over the threshold', 'Raise the cart above the threshold', 'Delivery changes to free'],
      ['Change address at checkout', 'Switch to a second address', 'Delivery price and date update'],
      ['Pickup point replaces address', 'Choose a pickup point', 'The address form is hidden'],
      ['Guest checkout keeps the cart', 'Continue as a guest', 'Every item is still in the cart'],
    ],
  },
  {
    suite: 'Cart',
    results: 'pppppppspp',
    cases: [
      'Add an item',
      'Remove an item',
      'Change a quantity',
      'Cart survives a refresh',
      'Sold-out item is flagged',
      'Price change is shown',
      'Save an item for later',
      'Share a cart by link',
      'Merge carts after sign-in',
      'Empty cart suggests items',
    ],
  },
  {
    suite: 'Account',
    results: 'ppppbpppp',
    cases: [
      'Sign up with email',
      'Sign in',
      'Sign out everywhere',
      'Reset a password',
      'Sign in with a passkey',
      'Change email address',
      'Add an address',
      'Delete a saved card',
      'Close an account',
    ],
  },
  {
    suite: 'Search',
    results: 'ppfpppuu',
    cases: [
      'Search by product name',
      'Search by category',
      'Misspelling still finds results',
      'Filter by price',
      'Filter by size',
      'Sort by newest',
      ['No results offers alternatives', 'Search for a word with no matches', 'Three related categories are offered'],
      [
        'Recent searches can be cleared',
        'Choose Clear next to recent searches',
        'The list empties and stays empty after a refresh',
      ],
    ],
  },
  {
    suite: 'Orders',
    results: 'uuuuuuu',
    cases: [
      ['Order history lists newest first', 'Open Orders', 'The newest order is at the top'],
      ['Track a shipped order', 'Open a shipped order', 'The carrier and latest scan are shown'],
      ['Cancel before dispatch', 'Cancel an order that has not shipped', 'The order is cancelled and a refund starts'],
      [
        'Cancel is blocked after dispatch',
        'Open an order that has shipped',
        'Cancel is unavailable and Return is offered',
      ],
      ['Start a return', 'Choose an item and a reason', 'A return label is created'],
      ['Download an invoice', 'Choose Download invoice', 'The PDF total matches the order'],
      ['Reorder past items', 'Choose Buy again', 'Items in stock are added to the cart'],
    ],
  },
];
