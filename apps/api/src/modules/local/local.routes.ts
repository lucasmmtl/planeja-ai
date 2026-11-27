import type { LocalProfile, LocalSchoolResponse } from '@planejai/shared';
import type { FastifyInstance } from 'fastify';
import type { LocalProfileService } from './local-profile';

/** Perfil do professor desta instalação, cadastro inicial e escolas. */
export async function localRoutes(app: FastifyInstance, options: { profiles: LocalProfileService }): Promise<void> {
  app.get('/local/profile', async (): Promise<LocalProfile> => options.profiles.profile());

  app.post('/local/setup', async (request, reply): Promise<LocalProfile> => {
    const profile = await options.profiles.setup(request.body);
    reply.status(201);
    return profile;
  });

  app.post('/local/schools', async (request, reply): Promise<LocalSchoolResponse> => {
    const result = await options.profiles.addSchool(request.body);
    reply.status(201);
    return result;
  });
}
