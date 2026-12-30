import { getImage } from 'astro:assets';

/** An optimized image as plain props, for React islands that can't use Astro's `<Image>`. */
export type ResponsiveImage = { src: string; srcSet: string; width: number; height: number };

export async function responsiveImage(
	image: ImageMetadata,
	widths: number[]
): Promise<ResponsiveImage> {
	const { src, srcSet } = await getImage({ src: image, width: widths.at(-1), widths });

	return { src, srcSet: srcSet.attribute, width: image.width, height: image.height };
}
