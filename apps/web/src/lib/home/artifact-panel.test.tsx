import { expect, it } from 'vitest';
import { ArtifactPanel } from '$lib/home/artifact-panel';

it('opens artifacts in the empty tab, then new tabs, and refocuses tabs already showing them', () => {
	const panel = new ArtifactPanel();
	panel.newTab();
	panel.openArtifact('a');
	panel.openArtifact('b');
	expect(panel.tabs.map((tab) => tab.view)).toEqual(['transcript', 'artifacts', 'artifacts']);
	expect(panel.tabs.map((tab) => tab.selectedKey)).toEqual([null, 'a', 'b']);

	panel.openArtifact('a');
	expect(panel.tabs).toHaveLength(3);
	expect(panel.activeTab.selectedKey).toBe('a');

	panel.closeTab(panel.activeTab.id);
	expect(panel.activeTab.selectedKey).toBe('b');
	panel.closeTab(panel.activeTab.id);
	expect(panel.activeTab.view).toBe('transcript');
});
