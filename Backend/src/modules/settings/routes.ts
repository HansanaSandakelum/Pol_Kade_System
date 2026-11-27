import { Router } from 'express';
import { route } from '../../lib/http';
import { SettingsPatch } from './schemas';
import { getSettings, updateSettings } from './service';

export const settingsRouter = Router();

route(settingsRouter, '/settings', {
  method: 'get',
  path: '/',
  summary: 'Get settings (with defaults)',
  tags: ['Settings'],
  handler: () => getSettings(),
});

route(settingsRouter, '/settings', {
  method: 'patch',
  path: '/',
  summary: 'Update settings (deep merge, validated)',
  tags: ['Settings'],
  permission: 'settings.manage',
  body: SettingsPatch,
  handler: ({ body, actor }) => updateSettings(actor, body),
});
