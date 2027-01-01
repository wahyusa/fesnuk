import { defineCollection } from 'astro:content';
import { glob } from 'astro/loaders';
import { courseFrontmatterSchema } from './lib/courses';

const courses = defineCollection({
	loader: glob({
		pattern: '**/*.md',
		base: './src/content/courses',
	}),
	schema: courseFrontmatterSchema,
});

export const collections = {
	courses,
};
