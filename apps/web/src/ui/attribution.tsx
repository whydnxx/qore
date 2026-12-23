import { Link } from 'wouter';

/** Required by ADDITIONAL-TERMS.md. It links to the legal notices, so keep both wherever people can see them. */
export const Attribution = () => (
  <p className="attribution">
    <Link href="/about">Powered by WYCA</Link>
  </p>
);
