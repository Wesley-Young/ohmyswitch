import { tracked } from '@trpc/server';

import type { StoreService } from '#core/store/service.ts';
import { publicProcedure, subscriptionSignal } from '#main/trpc/procedures.ts';

export function storeRoutes(store: StoreService) {
  return {
    // A signal to refetch after another process, such as the CLI, changed the data. No data goes through here.
    events: publicProcedure.subscription(async function* ({ ctx, signal }) {
      let sequence = 0;
      for await (const _ of store.events(subscriptionSignal(ctx.shutdown, signal))) {
        sequence++;
        yield tracked(String(sequence), { sequence });
      }
    }),
  };
}
