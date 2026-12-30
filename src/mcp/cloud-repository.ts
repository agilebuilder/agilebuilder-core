import { AppError } from '../errors/app-error.js';
import { CloudResourceRepository } from '../resources/cloud-repository.js';

// Restrict MCP exposure only; ordinary CLI cloud resource access is unchanged.
// An older server that omits the flag is treated as disabled.
export class McpCloudResourceRepository extends CloudResourceRepository {
  override async list(input: Parameters<CloudResourceRepository['list']>[0]) {
    const result = await super.list({ ...input, mcpOnly: true });
    const items = result.items.filter(item => item.mcpEnabled === true);
    return { ...result, items, total: items.length === result.items.length ? result.total : items.length };
  }

  override async get(spaceId: string, resourceId: string) {
    const resource = await super.get(spaceId, resourceId);
    if (resource.mcpEnabled !== true) {
      throw new AppError({ code: 'MCP_RESOURCE_DISABLED', message: 'This resource is not enabled for MCP.', category: 'permission' });
    }
    return resource;
  }
}
