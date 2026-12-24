import type { ExternalLinks } from '@maintainerr/contracts'
import { useQuery } from '@tanstack/react-query'
import GetApiHandler from '../utils/ApiHandler'

/** The addresses to link Plex and Tautulli at. They only change on a restart. */
export const useExternalLinks = () =>
  useQuery<ExternalLinks>({
    queryKey: ['app', 'links'],
    queryFn: async ({ signal }) =>
      await GetApiHandler<ExternalLinks>('/app/links', signal),
    staleTime: Infinity,
  })
