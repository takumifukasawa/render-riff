/**
 * What tells one app from another in the external API (S1b): every name the reusable files put on
 * disk, read from the environment or show in a message. One plain-data value per app, passed in;
 * render-riff's is app-identity.ts. Two apps with different ids never see each other's instances.
 */
import type { DiscoveryIdentity } from './discovery';

export type ApiAppIdentity = DiscoveryIdentity & {
  /** The app's name in messages a person reads. */
  readonly displayName: string;
  /** The method a connection must call first, with the token. */
  readonly helloMethod: string;
  readonly env: {
    /** `1` opens the endpoint, `0` keeps it closed. */
    readonly endpoint: string;
    /** Method effects to refuse (comma-separated). */
    readonly refuse: string;
    /** `1` marks a test run: the endpoint stays closed unless asked. */
    readonly testRun: string;
  };
  /** The command-line switch that opens the endpoint. */
  readonly endpointSwitch: string;
  /** How to start the app by hand (the MCP side never launches it). */
  readonly startCommand: string;
  /** Said once in brackets after `startCommand`. */
  readonly startNote?: string;
};
