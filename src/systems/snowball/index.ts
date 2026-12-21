/**
 * @file index.ts
 * @brief Snowball fight mode entry (#2209). Loaded by `lazy.ts` into the
 * `snowball` chunk the first time the menu entry is used (or a `?snow=` link
 * opens); single-player boot never reaches it.
 */

export { toggleSnowballPanel } from './panel.ts';
export {
    getSnowballSession,
    isSnowballActive,
    leaveSnowball,
    onSnowballChange,
    startSnowball,
    updateSnowball,
} from './registry.ts';
